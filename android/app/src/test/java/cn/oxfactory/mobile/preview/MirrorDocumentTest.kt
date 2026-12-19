package cn.oxfactory.mobile.preview
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MirrorDocumentTest {
 private fun load()=MirrorDocument.apply(null,JSONObject("""{"kind":"full","epoch":"doc1","rev":1,"nodes":[{"ref":"a","kind":"heading","text":"标题"},{"ref":"b","kind":"button","text":"选择"}]}"""))
 @Test fun deltaRetainsUnchangedNodesAndCanReorder(){
    val before=load()
    val d=MirrorDocument.apply(before,JSONObject("""{"kind":"delta","epoch":"doc1","base":1,"rev":2,"nodes":[{"ref":"b","kind":"button","text":"已选择"}],"order":["b","a"]}"""))
    assertEquals(listOf("已选择","标题"),d.nodes.map{it.text});assertSame(before.nodes[0],d.nodes[1])
    assertSame(d,MirrorDocument.apply(d,JSONObject("""{"kind":"unchanged","epoch":"doc1","rev":2}""")))
 }
 @Test fun staleOrUndisplayableFrameCannotMutateOldState(){
    val d=load()
    for (s in listOf("""{"kind":"delta","epoch":"doc2","base":1,"rev":2}""","""{"kind":"delta","epoch":"doc1","base":0,"rev":2}""",
        """{"kind":"delta","epoch":"doc1","base":1,"rev":2,"order":["b","b"]}""",
        """{"kind":"full","epoch":"doc1","rev":2,"nodes":[{"ref":"a","kind":"image","image":"file:///secret"}]}""")){
       assertTrue(runCatching{MirrorDocument.apply(d,JSONObject(s))}.isFailure)
    }
    assertEquals("选择",d.nodes[1].text)
 }
}
