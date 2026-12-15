import { openQueue } from './queue.js'
import { createServer } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { processOrder, flagReview } from './worker.js'
import { check } from './schedule.js'

const env = process.env
for (const key of ['SHOP','SHOPIFY_CLIENT_ID','SHOPIFY_CLIENT_SECRET','MONGODB_URI','MONGODB_DB','RECHARGE_TOKEN','PLANS','TIMEZONE'])
  check(env[key], 'Missing '+key)
check(/^[a-z0-9-]+\.myshopify\.com$/.test(env.SHOP),'Bad SHOP')
const entries = Object.entries(JSON.parse(env.PLANS))
check(entries.length && entries.every(([k,v])=>/^\d+$/.test(k)&&[3,6,12].includes(v)), 'Bad PLANS')
const calendar = new Intl.DateTimeFormat('sv-SE',{timeZone:env.TIMEZONE})
const queue = await openQueue(env.MONGODB_URI,env.MONGODB_DB)

async function tick() {
  let delay = 1000
  try {
    const row = await queue.claim()
    if (!row) return
    const {data:job,save} = row
    try {
      const state = await processOrder(job,save,calendar.format(new Date()))
      await save(state,state==='waiting'?Date.now()+(job.dates[0]<=calendar.format(new Date())?600000:3600000):null,0)
      if (state !== row.state) console.log(row.id,state)
    } catch (error) {
      console.error(row.id,error.message)
      if (job.master && row.attempts >= 2) {
        try { await flagReview(job) } catch (e) { console.error(row.id,'Review tag failed',e.message) }
      }
      await save('retry',Date.now()+Math.min(3600000,5000*2**Math.min(row.attempts,10)),row.attempts+1)
    }
    delay = 10
  } catch (error) { console.error(error.message) }
  finally { setTimeout(tick,delay) }
}

createServer(async(req,res)=>{
  const reply = code=>res.writeHead(code).end()
  if (req.method!=='POST'||req.url!=='/webhooks/orders-paid') return reply(404)
  try {
    const chunks=[]
    let size=0
    for await (const part of req) {
      size+=part.length
      if(size>5000000) return reply(413)
      chunks.push(part)
    }
    const raw=Buffer.concat(chunks)
    const mac=createHmac('sha256',env.WEBHOOK_SECRET || env.SHOPIFY_CLIENT_SECRET).update(raw).digest()
    const sig=Buffer.from(req.headers['x-shopify-hmac-sha256']||'','base64')
    if(sig.length!==mac.length||!timingSafeEqual(mac,sig)||
       req.headers['x-shopify-shop-domain']!==env.SHOP||
       req.headers['x-shopify-topic']!=='orders/paid') return reply(401)
    const body=JSON.parse(raw)
    if(body.source_name!=='web') return reply(204)
    const order=String(body.id)
    if(!/^\d+$/.test(order)) return reply(400)
    await queue.enqueue({order,purchased:calendar.format(new Date(body.created_at))})
    reply(204)
  } catch(error) { console.error(error.name); reply(500) }
}).listen(Number(env.PORT||3000),()=>{console.log('Webhook listener ready');tick()})
