export function shopifyClient(env, send=fetch, now=Date.now) {
  let token, expires=0, pending
  async function exchange() {
    const response=await send('https://'+env.SHOP+'/admin/oauth/access_token',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      body:new URLSearchParams({grant_type:'client_credentials',
        client_id:env.SHOPIFY_CLIENT_ID,client_secret:env.SHOPIFY_CLIENT_SECRET})
    })
    if (!response.ok) throw Error('Shopify client credentials HTTP '+response.status)
    const data=await response.json()
    if (!data.access_token || !(data.expires_in>0)) throw Error('Invalid Shopify token response')
    token=data.access_token
    expires=now()+data.expires_in*1000-60000
  }
  return async function graphql(body) {
    for (let attempt=0;attempt<2;attempt++) {
      if (!token || now()>=expires) {
        pending ||= exchange().finally(()=>{pending=null})
        await pending
      }
      const used=token
      const response=await send('https://'+env.SHOP+'/admin/api/2026-10/graphql.json',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
        headers:{'Content-Type':'application/json','X-Shopify-Access-Token':used},
        body:JSON.stringify(body)
      })
      if (response.status===401 && !attempt) {
        if (used===token) token=null
        continue
      }
      if (!response.ok) throw Error('Shopify Admin HTTP '+response.status)
      return response.json()
    }
  }
}