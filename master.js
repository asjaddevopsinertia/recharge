import { check } from './schedule.js'

const gid = id => 'gid://shopify/Order/' + id
const states = ['MG: Active','MG: Complete','MG: Awaiting fulfillment','MG: Fulfilled','MG: Review','MG: Cancelled']

export async function tag(shop,id,current,labels,state) {
  const tags = [...labels,state].filter(t=>!current.includes(t))
  if (tags.length) await shop('AddTags',{id:gid(id),tags})
  const stale = current.filter(t=>states.includes(t) && t!==state)
  if (stale.length) await shop('RemoveTags',{id:gid(id),tags:stale})
}

export function masterTags(job) {
  return ['Monthly Grove Box','MG: Master','MG: Do not ship','MG: '+job.dates.length+' months',
    'MG: Start '+job.dates[0].slice(0,7),'MG: End '+job.dates.at(-1).slice(0,7)]
}

// A lost POST response must never trigger another clone. Reconcile by ID/date
// or leave the job for review if the outcome is ambiguous.
export async function prepareFirst(job,api,save,today) {
  if (job.first) return
  const read = async()=>api('purchase_item_id='+job.subscription+'&status=queued')
  let rows = await read()
  if (!job.cloneRequested) {
    check(today < job.dates[0] && rows.length===job.ids.length &&
      job.ids.every(id=>rows.some(r=>r.id===id)), 'Review first prepaid shipment')
    job.cloneRequested=true
    await save()
    const clone=await api(null,job.ids[0],job.dates[0],true)
    job.cloneId=clone.id
    await save()
    rows=await read()
  }
  const extra=rows.filter(r=>!job.ids.includes(r.id))
  check(extra.length===1 && extra[0].id && (!job.cloneId || extra[0].id===job.cloneId),
    'Review clone result before retrying manually')
  const ids=[extra[0].id,...job.ids]
  check(rows.length===ids.length && ids.every((id,i)=>rows.some(r=>
    r.id===id && r.is_prepaid && r.status==='queued' && r.line_items.length===1 &&
    r.line_items[0].purchase_item_id===job.subscription &&
    r.scheduled_at.slice(0,10)===job.dates[i])), 'Review cloned shipment schedule')
  job.first=extra[0].id
  await save()
}

export async function allShipped(job,shop,api,save) {
  const rows=await api('purchase_item_id='+job.subscription)
  const ids=[job.first,...job.ids]
  const seen=new Set([job.order])
  job.children ||= {}
  let complete=true
  for (const [index,id] of ids.entries()) {
    const row=rows.find(r=>r.id===id)
    check(row && row.line_items.length===1 && row.line_items[0].purchase_item_id===job.subscription,
      'Review missing or shared shipment '+id)
    if (row.status==='queued') { complete=false; continue }
    const child=String(row.external_order_id?.ecommerce)
    check(row.status==='success' && /^\d+$/.test(child) && !seen.has(child) &&
      (!job.children[id] || job.children[id]===child),'Review Recharge order '+id)
    seen.add(child)
    const order=await shop('Shipment',{id:gid(child)})
    check(order.lineItems.nodes.length===1 && order.lineItems.nodes[0].variant?.id==='gid://shopify/ProductVariant/'+job.variant &&
      Number(order.currentTotalPriceSet.shopMoney.amount)===0,'Review shipment amount or variant '+child)
    const shipped=order.displayFulfillmentStatus==='FULFILLED'
    await tag(shop,child,order.tags,['Monthly Grove Box','MG: Shipment','MG: Master '+job.name,
      'MG: Shipment '+(index+1)+' of '+ids.length,'MG: Pick '+job.dates[index]],
      order.cancelledAt?'MG: Cancelled':shipped?'MG: Fulfilled':'MG: Awaiting fulfillment')
    check(!order.cancelledAt,'Cancelled child '+child)
    if (!job.children[id]) { job.children[id]=child; await save() }
    if (!shipped) complete=false
  }
  return complete
}

