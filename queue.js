import { MongoClient } from 'mongodb'
import { randomUUID } from 'node:crypto'

export async function openQueue(uri, database) {
  const client = new MongoClient(uri, {serverSelectionTimeoutMS:5000, writeConcern:{w:'majority'}})
  try {
    await client.connect()
    const jobs = client.db(database).collection('jobs')
    await jobs.createIndex({due:1})
    return {
      close:()=>client.close(),
      enqueue(data) {
        return jobs.updateOne({_id:data.order}, {$setOnInsert:{
          data, state:'new', due:new Date(0), attempts:0
        }}, {upsert:true})
      },
      async claim(now=Date.now()) {
        const owner=randomUUID()
        const lease=()=>new Date(now+300000)
        const row=await jobs.findOneAndUpdate({due:{$lte:new Date(now)}},
          {$set:{owner,due:lease()}}, {sort:{due:1},returnDocument:'after'})
        if (!row) return null
        const save=async(state='running',due=null,attempts=row.attempts)=>{
          const running=state==='running'
          const next=running?new Date(Date.now()+300000):due===null?null:new Date(due)
          const result=await jobs.updateOne({_id:row._id,owner},
            {$set:{state,data:row.data,due:next,attempts,owner:running?owner:null}})
          if (!result.matchedCount) throw Error('Job ownership changed')
        }
        return {...row,id:row._id,save}
      }
    }
  } catch(error) {
    await client.close()
    throw error
  }
}