package cn.oxfactory.mobile.preview

import android.content.ContentValues
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

/** Disposable private databases only; no network or main application DB reset. */
@RunWith(AndroidJUnit4::class)
class CacheStoreTest {
    @Test fun independentStreamAndSteerSurviveReopenThenFinishInOrder()=database {c,name->
        val scope=conversationScope("qa-timeline","pc","present")
        val job=MessageEntry("job:j","",1,state="running",jobId="j",progressOnly=true)
        val first=MessageEntry("public:j:0","第一条",2,kind="progress",state="running",jobId="j",progressOnly=true)
        val steer=MessageEntry("public:j:1","插话",3,true,"steer",jobId="j",relatedJobId="s")
        val next=first.copy(id="public:j:2",text="插话之后",time=4)
        LocalStore(c,name).use {it.merge(scope,listOf(job,first,steer,next))}
        LocalStore(c,name).use {db->
            assertEquals(listOf("第一条","插话","插话之后"),conversationEntries(db.entries(scope)).map {it.text})
            assertEquals("j",deliveryConversation(Delivery("op","qa-timeline","pc","present",json("body" to json("message" to "插话")).toString(),"delivered","",3,
                result=json("request" to json("id" to "r","jobId" to "s")).toString()),db.entries(scope)).replyJobId)
            db.merge(scope,listOf(job.copy(text="最终回复",time=5,state="completed",progressOnly=false)))
        }
        LocalStore(c,name).use {db->
            db.merge(scope,listOf(job,first.copy(text="迟到的旧内容")))
            assertEquals(listOf("插话","最终回复"),conversationEntries(db.entries(scope)).map {it.text})
            assertEquals(4,db.entries(scope).size)
        }
    }
    private fun database(test:(android.content.Context,String)->Unit) {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        val c=InstrumentationRegistry.getInstrumentation().targetContext
        val name="qa-cache-${UUID.randomUUID()}.db"
        try {test(c,name)}finally {check(name.startsWith("qa-cache-"));c.deleteDatabase(name)}
    }
    private fun device()=HubDevice("pc","pc",false,"owner",json("workers" to JSONArray(listOf(json("id" to "present")))))
    @Test fun legacyStreamingCacheClosesPersistsAndRejectsLateActiveSnapshot()=database {c,name->
        val scope=conversationScope("qa-terminal","pc","present")
        val legacy=json("id" to "job:j","kind" to "reply","state" to "running","text" to "升级前的公开过程","full" to true)
        LocalStore(c,name).use {db->
            db.writableDatabase.insertOrThrow("messages",null,ContentValues().apply {
                put("scope",scope);put("id","job:j");put("time",1);put("value",legacy.toString())
            })
            db.merge(scope,detailEntries(json("jobs" to JSONArray(listOf(json("id" to "j","status" to "completed")))),preview=true))
        }
        LocalStore(c,name).use {db->
            val ended=db.entries(scope).single()
            assertEquals("升级前的公开过程",ended.text);assertEquals("已结束",messageStatusLabel(ended));assertTrue(ended.progressOnly)
            db.merge(scope,listOf(MessageEntry.from(legacy)))
            assertEquals(ended,db.entries(scope).single())
            db.merge(scope,listOf(ended.copy(text="真正的最终答案",progressOnly=false)))
            assertEquals("完成",messageStatusLabel(db.entries(scope).single()))
            assertEquals("真正的最终答案",db.entries(scope).single().text)
        }
    }
    @Test fun clearIncludesRemovedWorkersPreservesOtherAccountDraftsAndOutbox()=database {c,name->
        LocalStore(c,name).use {db->
            val a="qa-account-a";val b="qa-account-b"
            val current=conversationScope(a,"pc","present");val removed=conversationScope(a,"old-pc","deleted-worker")
            val other=conversationScope(b,"pc","present");val msg=MessageEntry("one","缓存",1)
            val old=db.cacheGeneration(a)
            assertTrue(db.mergeScoped(a,current,listOf(msg),old));assertTrue(db.mergeScoped(a,removed,listOf(msg),old))
            assertTrue(db.mergeScoped(b,other,listOf(msg),db.cacheGeneration(b)))
            db.put("draft:$current","草稿");db.put("files:$current","保留的附件索引")
            db.put("preview-state:$removed","旧预取状态");db.put("visited:$removed","1")
            db.delivery(Delivery("outbox",a,"pc","present","{}","uncertain","",1))
            assertEquals(setOf(current,removed),db.clearMessages(a,listOf(device())).toSet())
            assertTrue(db.entries(current).isEmpty());assertTrue(db.entries(removed).isEmpty());assertEquals(1,db.entries(other).size)
            assertEquals("草稿",db.get("draft:$current"));assertEquals("保留的附件索引",db.get("files:$current"))
            assertEquals("",db.get("preview-state:$removed"));assertEquals("",db.get("visited:$removed"))
            assertEquals("outbox",db.deliveries(a).single().id)
            assertFalse("Old in-flight response must not undo clearing",db.mergeScoped(a,current,listOf(msg),old))
            assertTrue(db.entries(current).isEmpty())
            assertTrue("A genuinely new fetch may populate cache",db.mergeScoped(a,current,listOf(msg),db.cacheGeneration(a)))
        }
    }
    @Test fun schemaUpgradePreservesDataAndOnlyAttributesKnownLegacyScopes()=database {c,name->
        val account="qa-legacy";val scope=conversationScope(account,"pc","present");val orphan="unattributed-legacy-hash"
        c.openOrCreateDatabase(name,0,null).use {db->
            db.execSQL("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            db.execSQL("CREATE TABLE messages (scope TEXT, id TEXT, time INTEGER, value TEXT NOT NULL, PRIMARY KEY(scope,id))")
            db.execSQL("CREATE INDEX message_time ON messages(scope,time)")
            db.execSQL("CREATE TABLE delivery (id TEXT PRIMARY KEY, account TEXT, device TEXT, worker TEXT, envelope TEXT, phase TEXT, error TEXT, created INTEGER, files TEXT, result TEXT)")
            val d=device();val state=json("devices" to JSONArray(listOf(json("id" to d.id,"snapshot" to d.snapshot))))
            db.insertOrThrow("kv",null,ContentValues().apply {put("key","state:$account");put("value",state.toString())})
            db.insertOrThrow("kv",null,ContentValues().apply {put("key","draft:$scope");put("value","保留迁移草稿")})
            for(key in listOf(scope,orphan))db.insertOrThrow("messages",null,ContentValues().apply {put("scope",key);put("id","one");put("time",1);put("value",MessageEntry("one","历史",1).toJson().toString())})
            db.version=1
        }
        LocalStore(c,name).use {db->
            assertEquals(1,db.entries(scope).size);assertEquals("保留迁移草稿",db.get("draft:$scope"))
            // Even if the current directory has since removed this employee,
            // upgrade remembers the last saved directory's scope ownership.
            assertTrue(db.clearMessages(account,emptyList()).contains(scope));assertTrue(db.entries(scope).isEmpty())
            assertEquals("Never guess ownership of legacy hashes",1,db.entries(orphan).size)
            assertEquals("保留迁移草稿",db.get("draft:$scope"))
        }
    }
}
