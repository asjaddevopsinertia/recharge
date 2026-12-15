import pickDays from './pick-days.json' with { type: 'json' }

export function dates(month, count) {
  check(/^20\d\d-(0[1-9]|1[012])$/.test(month), 'Invalid Start month')
  check([3,6,12].includes(count), 'Invalid prepaid duration')
  const [year, first] = month.split('-').map(Number)
  return Array.from({length:count}, (_,i) => {
    const offset = first - 1 + i
    const key = String(offset % 12 + 1).padStart(2,'0')
    return [year + Math.floor(offset / 12), key, String(pickDays[key]).padStart(2,'0')].join('-')
  })
}

// Reject dates that cannot repeat every year, including February 29.
for (const [index, max] of [31,28,31,30,31,30,31,31,30,31,30,31].entries()) {
  const key = String(index + 1).padStart(2,'0')
  const day = pickDays[key]
  check(Number.isInteger(day) && day >= 1 && day <= max, 'Invalid pick day for month ' + key)
}

export function check(condition, message) {
  if (!condition) throw Error(message)
}

export async function schedule(job, api, save) {
  if (!job.ids) {
    const matches = (await api('external_order_id='+job.order)).filter(o =>
      String(o.external_order_id?.ecommerce) === job.order && o.status === 'success')
      .flatMap(o => o.line_items).filter(l =>
        l.purchase_item_type === 'subscription' &&
        String(l.external_variant_id?.ecommerce) === job.variant)
    check(matches.length === 1 && matches[0].purchase_item_id, 'Waiting for unique Recharge subscription')
    job.subscription = matches[0].purchase_item_id
  }
  async function read() {
    const orders = (await api('purchase_item_id='+job.subscription+'&status=queued'))
    check(orders.length === job.dates.length-1 && orders.every(o =>
      o.status === 'queued' && o.is_prepaid && o.line_items.length === 1 &&
      o.line_items[0].purchase_item_id === job.subscription && o.scheduled_at && o.id),
      'Incomplete or shared Recharge queue')
    return orders
  }
  const orders = await read()
  if (!job.ids) {
    job.ids = orders.sort((a,b)=>a.scheduled_at.localeCompare(b.scheduled_at)).map(o=>o.id)
    check(new Set(job.ids).size === orders.length, 'Duplicate queued order')
    await save()
  }
  const ordered = rows => job.ids.map(id => {
    const row = rows.find(o=>o.id === id)
    check(row, 'Recharge queue changed')
    return row
  })
  const rows = ordered(orders)
  for (let i=rows.length-1; i>=0; i--) {
    const target = job.dates[i+1]
    if (rows[i].scheduled_at.slice(0,10) !== target) await api(null, rows[i].id, target)
  }
  check(ordered(await read()).every((o,i)=>o.scheduled_at.slice(0,10) === job.dates[i+1]),
    'Recharge dates failed verification')
}


