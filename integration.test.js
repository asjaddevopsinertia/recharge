import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { MongoClient } from 'mongodb'
import { openQueue } from './queue.js'
import { shopifyClient } from './shopify.js'

test('client credentials cache, expiry and one 401 retry',async()=>{
  let time=0,count=0,reject=false
  const request=shopifyClient({SHOP:'test.myshopify.com',SHOPIFY_CLIENT_ID:'id',SHOPIFY_CLIENT_SECRET:'secret'},
    async(url,options)=>{
      if(url.endsWith('/access_token')){
        assert.equal(options.body.get('grant_type'),'client_credentials')
        assert.equal(options.body.get('client_secret'),'secret')
        return Response.json({access_token:'token'+(++count),expires_in:3600})
      }
      assert.equal(options.headers['X-Shopify-Access-Token'],'token'+count)
      if(reject){reject=false;return new Response(null,{status:401})}
      return Response.json({data:{}})
    },()=>time)
  await Promise.all([request({}),request({})])
  assert.equal(count,1)
  time=3550000
  await request({})
  assert.equal(count,2)
  reject=true
  await request({})
  assert.equal(count,3)
})

test('MongoDB deduplication, checkpoints, leases, retries and completion',
  {skip:!process.env.TEST_MONGODB_URI}, async()=>{
    const uri=process.env.TEST_MONGODB_URI
    const db='mg_test_'+randomUUID().replaceAll('-','')
    const queue=await openQueue(uri,db)
    try {
      await queue.enqueue({order:'123'})
      const claims=await Promise.all([queue.claim(),queue.claim()])
      assert.equal(claims.filter(Boolean).length,1)
      const row=claims.find(Boolean)
      row.data.cloneRequested=true
      await row.save()
      await queue.enqueue({order:'123'})
      assert.equal(await queue.claim(),null)
      const now=Date.now()+310000
      const recovered=await queue.claim(now)
      assert.equal(recovered.data.cloneRequested,true)
      await assert.rejects(row.save(),/ownership/)
      await recovered.save('retry',now+100,1)
      assert.equal(await queue.claim(now),null)
      const retry=await queue.claim(now+101)
      assert.equal(retry.attempts,1)
      await retry.save('complete')
      await queue.enqueue({order:'123'})
      assert.equal(await queue.claim(now+999999),null)
    } finally {
      await queue.close()
      const cleanup=new MongoClient(uri)
      try { await cleanup.db(db).dropDatabase() } finally { await cleanup.close() }
    }
  })