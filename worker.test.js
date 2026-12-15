import test from 'node:test'
import assert from 'node:assert/strict'
import { dates } from './schedule.js'
import { processOrder } from './worker.js'

test('calendar months and validation',()=>{
  assert.deepEqual(dates('2027-12',3),['2027-12-06','2028-01-04','2028-02-01'])
  assert.equal(dates('2027-03',12).at(-1),'2028-02-01')
  assert.throws(()=>dates('2027-13',6))
  assert.throws(()=>dates('2027-03',4))
})

function fixture() {
  const list = (...nodes)=>({nodes,pageInfo:{hasNextPage:false}})
  const line={id:'line/1',variant:{id:'variant/2'},sellingPlan:{sellingPlanId:'plan/3'},
    customAttributes:[{key:'Start month',value:'2027-03'}]}
  const fo={id:'fo',assignedLocation:{location:{id:'gid://shopify/Location/99'}},fulfillmentHolds:[],lineItems:list({id:'item',remainingQuantity:1,lineItem:line},
    {id:'regular',remainingQuantity:1,lineItem:{id:'other'}})}
  const order={name:'#1001',tags:[],displayFinancialStatus:'PAID',lineItems:list(line),fulfillmentOrders:list(fo)}
  const calls=[]
  async function shop(name,args) {
    calls.push([name,args])
    if(name==='Inspect') return order
    if(name==='Shipment') return {tags:[],lineItems:list({variant:{id:'gid://shopify/ProductVariant/2'}}),
      displayFulfillmentStatus:args.id.endsWith('/105')&&!state.final?'UNFULFILLED':'FULFILLED',
      currentTotalPriceSet:{shopMoney:{amount:state.amount||'0.00'}}}
    if(name==='Hold') {
      fo.fulfillmentHolds.push({heldByRequestingApp:true,handle:args.input.handle,id:'mine'})
      return {fulfillmentOrder:fo}
    }
  }
  const item={purchase_item_type:'subscription',purchase_item_id:42,external_variant_id:{ecommerce:'2'}}
  const rows=dates('2027-01',6).slice(0,5).map((scheduled_at,i)=>({
    scheduled_at,id:i+1,status:'queued',is_prepaid:true,line_items:[item]}))
  let job={order:'123',purchased:'2026-12-11'}
  let snapshot
  const state={rows,calls,order,run:day=>processOrder(job,()=>{snapshot=structuredClone(job)},day,shop,
    async(filter,id,date,clone)=>{
      if(clone){const row={...rows[0],scheduled_at:date,id:6};rows.push(row);if(state.lost)throw Error('timeout');return row}
      if(filter?.startsWith('external')) return [{status:'success',external_order_id:{ecommerce:'123'},line_items:[item]}]
      if(filter) return structuredClone(rows)
      if(state.fail===id) throw Error('interrupted')
      rows[id-1].scheduled_at=date
    },{'3':6},'99'),restart:()=>{job=structuredClone(snapshot)}}
  return state
}

test('hold only prepaid item, recover interrupted updates, complete only after all six fulfillments',async()=>{
  const s=fixture()
  s.fail=3
  await assert.rejects(s.run('2026-12-11'),/interrupted/)
  s.restart()
  s.fail=null
  assert.equal(await s.run('2026-12-12'),'waiting')
  assert.deepEqual(s.rows.slice(0,5).map(r=>r.scheduled_at),['2027-04-12','2027-05-10','2027-06-07','2027-07-12','2027-08-09'])
  assert.equal(await s.run('2027-03-14'),'waiting')
  assert.equal(s.calls.filter(([n])=>n==='Hold').length,1)
  assert.deepEqual(s.calls[1][1].input.fulfillmentOrderLineItems,[{id:'item',quantity:1}])
  assert.equal(s.rows[5].scheduled_at,'2027-03-15')
  assert.equal(await s.run('2027-03-15'),'waiting')
  ship(s)
  assert.equal(await s.run('2027-08-09'),'waiting')
  assert.ok(!s.calls.some(([n])=>n==='Release'))
  assert.ok(s.calls.some(([,a])=>a.tags?.includes('MG: Master #1001') && a.tags.includes('MG: Shipment 1 of 6') && a.tags.includes('MG: Pick 2027-03-15')))
  s.final=true
  assert.equal(await s.run('2027-08-16'),'complete')
  assert.deepEqual(s.calls.slice(-3).map(([n])=>n),['Release','CompleteMaster','AddTags'])
  assert.equal(s.calls.at(-2)[1].input.notifyCustomer,false)
  assert.ok(s.calls.at(-1)[1].tags.includes('MG: Complete'))
})

test('incomplete queue and cancellation prevent release',async()=>{
  const s=fixture()
  s.rows.pop()
  await assert.rejects(s.run('2027-03-15'),/Incomplete/)
  s.order.cancelledAt='2027-03-15'
  assert.equal(await s.run('2027-03-15'),'cancelled')
  assert.ok(!s.calls.some(([name])=>name==='Release'))
})



test('same pick dates in leap and later years without weekday shifts',()=>{
  for (const year of [2028,2029,2035]) {
    assert.deepEqual(dates(year+'-01',12).map(d=>d.slice(5)),[
      '01-04','02-01','03-15','04-12','05-10','06-07',
      '07-12','08-09','09-13','10-18','11-15','12-06'])
  }
})

function ship(s) {
  for(const row of s.rows) Object.assign(row,{status:'success',external_order_id:{ecommerce:String(100+row.id)}})
}

test('lost clone response is reconciled without a duplicate',async()=>{
  const s=fixture()
  s.lost=true
  await assert.rejects(s.run('2026-12-11'),/timeout/)
  s.restart()
  assert.equal(await s.run('2026-12-12'),'waiting')
  assert.equal(s.rows.length,6)
})

test('nonzero child stops completion',async()=>{
  const s=fixture()
  await s.run('2026-12-11')
  ship(s)
  s.amount='75'
  await assert.rejects(s.run('2027-08-20'),/amount/)
  assert.ok(!s.calls.some(([n])=>n==='Release'))
})
