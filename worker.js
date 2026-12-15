import { tag,masterTags,prepareFirst,allShipped } from './master.js'
import { readFileSync } from 'node:fs'
import { check, dates, schedule } from './schedule.js'
const query = readFileSync(new URL('operations.graphql', import.meta.url),'utf8')
const env = process.env
import { shopifyClient } from './shopify.js'
const shopify=shopifyClient(env)
const plans = JSON.parse(env.PLANS || '{}')
const short = id => id?.split('/').at(-1)
const nodes = connection => {
  check(!connection.pageInfo.hasNextPage,'Manual review required for large order')
  return connection.nodes
}

async function request(url, headers, method, body) {
  const r = await fetch(url,{method, headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(15000)})
  check(r.ok, new URL(url).hostname+' HTTP '+r.status)
  return r.json()
}

async function shop(operationName, variables) {
  const result = await shopify({query,operationName,variables})
  check(!result.errors, result.errors?.[0]?.message)
  const data = Object.values(result.data)[0]
  check(data && !data.userErrors?.length, data?.userErrors?.[0]?.message || 'Order unavailable')
  return data
}

async function recharge(filter, id, scheduled_at, clone=false) {
  const result = await request('https://api.rechargeapps.com/orders'+(id?'/'+id+(clone?'/clone':''):'?limit=100&'+filter),
    {'X-Recharge-Access-Token':env.RECHARGE_TOKEN,'X-Recharge-Version':'v2'},
    clone?'POST':id?'PUT':'GET', clone?{scheduled_at,type:'subscriptions'}:id?{scheduled_at}:undefined)
  check(!result.next_cursor,'Recharge results truncated')
  return clone?result.order:result.orders
}

export async function processOrder(job, save, today, graphql=shop, api=recharge, config=plans, location=env.MASTER_LOCATION_ID) {
  const order = await graphql('Inspect',{id:'gid://shopify/Order/'+job.order})
  if (order.cancelledAt || order.displayFinancialStatus === 'REFUNDED') {
    if (job.dates) await tag(graphql,job.order,order.tags,masterTags(job),'MG: Cancelled')
    return 'cancelled'
  }
  check(order.displayFinancialStatus === 'PAID','Review payment status')
  const lines = nodes(order.lineItems).filter(l=>Object.hasOwn(config,short(l.sellingPlan?.sellingPlanId)))
  if (!lines.length && !job.hold) return 'ignored'
  check(lines.length === 1,'Expected one configured prepaid line')
  const line = lines[0]
  if (job.closing && line.unfulfilledQuantity===0) {
    await tag(graphql,job.order,order.tags,masterTags(job),'MG: Complete')
    return 'complete'
  }
  check(!job.releasing,'Review legacy release before migration')
  job.master=true
  await save()
  const handle = 'prepaid-'+short(line.id)
  const matches = nodes(order.fulfillmentOrders).filter(fo=> !['CLOSED','CANCELLED'].includes(fo.status))
    .flatMap(fo=>nodes(fo.lineItems).filter(l=>l.lineItem.id===line.id && l.remainingQuantity)
      .map(item=>({fo,item})))
  check(matches.length===1,'Waiting for single fulfillment assignment')
  const {fo,item} = matches[0]
  const owned = x=>x.fulfillmentHolds.find(h=>h.heldByRequestingApp && h.handle===handle)
  let hold = owned(fo)
  let fulfillment = fo.id
  if (!hold && !job.closing) {
    check(!job.hold,'Missing prepaid hold')
    const result = await graphql('Hold',{id:fo.id,input:{handle,reason:'OTHER',
      reasonNotes:'Monthly Grove Box master - DO NOT SHIP',fulfillmentOrderLineItems:[{id:item.id,quantity:item.remainingQuantity}]}})
    fulfillment = result.fulfillmentOrder.id
    hold = owned(result.fulfillmentOrder)
  }
  check((hold?.id && (!job.hold || job.hold===hold.id)) || (job.closing && !hold && job.fulfillment===fo.id),'Check fulfillment hold')
  job.hold ||= hold.id
  job.name ||= order.name
  job.fulfillment = fulfillment
  await save()
  if (!job.dates) {
    const start = line.customAttributes.find(a=>a.key==='Start month')?.value
    check(start > job.purchased.slice(0,7),'Expected a future Start month')
    job.variant = short(line.variant?.id)
    check(job.variant,'Missing variant')
    job.dates = dates(start,config[short(line.sellingPlan.sellingPlanId)])
    await save()
  }
  if (!order.tags.includes('MG: Review')) await tag(graphql,job.order,order.tags,masterTags(job),'MG: Active')
  if (!job.verified) {
    await schedule(job, api, save)
    job.verified = true
    await save()
  }
  await prepareFirst(job,api,save,today)
  if (today < job.dates[0] || !await allShipped(job,graphql,api,save)) {
    if (order.tags.includes('MG: Review')) await tag(graphql,job.order,order.tags,masterTags(job),'MG: Active')
    return 'waiting'
  }
  check(location && fo.assignedLocation?.location?.id==='gid://shopify/Location/'+location,
    'Confirm warehouse exclusion and configure MASTER_LOCATION_ID')
  check(fo.fulfillmentHolds.every(h=>h.id===job.hold),'Another hold prevents completion')
  job.closing=true
  await save()
  if (hold) await graphql('Release',{id:fo.id,holds:[hold.id]})
  await graphql('CompleteMaster',{input:{notifyCustomer:false,lineItemsByFulfillmentOrder:[
    {fulfillmentOrderId:fo.id,fulfillmentOrderLineItems:[{id:item.id,quantity:item.remainingQuantity}]}
  ]}})
  await tag(graphql,job.order,order.tags,masterTags(job),'MG: Complete')
  return 'complete'
}

export async function flagReview(job) {
  const id='gid://shopify/Order/'+job.order
  const {tags}=await shop('Inspect',{id})
  await tag(shop,job.order,tags,['Monthly Grove Box','MG: Master','MG: Do not ship'],'MG: Review')
}
