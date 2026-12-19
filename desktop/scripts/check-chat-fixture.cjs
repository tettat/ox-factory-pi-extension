'use strict';
// Product renderer + preload + authenticated detached core + image protocol.
// All fixture data is synthetic. Do not read/write the user's OS clipboard.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const sample='iVBORw0KGgoAAAANSUhEUgAAAAkAAAAGCAIAAACepSOSAAAAD0lEQVR4nGMoxA0YBpEcAHipR4Mu8h22AAAAAElFTkSuQmCC';
function seed(root,j){
  const dir=path.join(root,'attachments','web-talk');fs.mkdirSync(dir,{recursive:true});const bytes=Buffer.from(sample,'base64'),sha256=createHash('sha256').update(bytes).digest('hex');
  const make=(id,scope)=>{const m={id,name:'合成图片.png',mimeType:'image/png',size:bytes.length,sha256,storageName:id+'.png',...scope};
    fs.writeFileSync(path.join(dir,m.storageName),bytes);fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify(m));return m;};
  j.attachments=[make('timg_demoin_0123456789abcdef',{requestId:'wtalk_demo_image'})];
  const out=make('timg_demoout_0123456789abcdef',{requestId:'reply:'+j.id,replyTo:{worker:j.worker,jobId:j.id}});
  j.fullOutput+='\n\n![回复图片](/api/talk-attachments/'+out.id+'/content)';
}
async function verify(win,sessionId){
  const verifyInWindow=async(sample,sessionId)=>{
    const q=id=>document.getElementById(id),b=window.oxDesktop;
    const until=async(test,label)=>{const end=Date.now()+10000;while(!await test()){if(Date.now()>end)throw Error(label);await new Promise(r=>setTimeout(r,50));}};
    const tool=async(name,input={})=>{const r=await b.tools.call({name,input});if(!r.ok)throw Error('fixture tool '+name+' '+r.error.code);return r.value;};
    const original=(await tool('ui.state')).activeTabId;if(!original.startsWith('library:'))throw Error('fixture needs employee tab');
    await until(()=>{const imgs=[...q('library-messages-list').querySelectorAll('.msg-attachments img')];return imgs.length===2&&imgs.every(x=>x.complete&&x.naturalWidth===9);},'employee input/reply did not display actual pixels');
    const img=q('library-messages-list').querySelector('.msg-attachments button');img.click();
    await until(()=>q('chat-image-lightbox').open&&q('chat-image-lightbox-img').naturalWidth===9,'image lightbox not visible');
    q('chat-image-lightbox-close-btn').click();if(q('library-messages-list').innerText.includes('/api/talk-attachments/'))throw Error('raw receipt leaked');
    await tool('ui.tab.activate',{id:'session:'+sessionId});await until(()=>!q('view-session').hidden,'session not active');
    const input=q('composer-input'),dt=new DataTransfer(),bytes=Uint8Array.from(atob(sample),s=>s.charCodeAt(0));
    dt.items.add(new File([bytes],'剪贴板.png',{type:'image/png'}));
    const paste=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});input.dispatchEvent(paste);
    if(!paste.defaultPrevented)throw Error('pasted image not handled');
    await until(()=>q('composer-attachments').querySelector('img')?.naturalWidth===9,'pasted image thumbnail did not render');
    const r=await b.chatImages.drafts({scope:'session:'+sessionId});if(!r.ok||r.value.attachments.length!==1)throw Error('draft not bound to the right session');
    const plain=new DataTransfer();plain.setData('text/plain','普通文字');const pasteText=new ClipboardEvent('paste',{clipboardData:plain,bubbles:true,cancelable:true});input.dispatchEvent(pasteText);if(pasteText.defaultPrevented)throw Error('ordinary paste intercepted');
    q('composer-attachments').querySelector('.composer-att-remove').click();
    await until(async()=>!(await b.chatImages.drafts({scope:'session:'+sessionId})).value.attachments.length,'draft not removed');
    await tool('ui.tab.activate',{id:original});await until(()=>!q('view-library').hidden,'employee tab not restored');
  };
  await win.webContents.executeJavaScript('('+verifyInWindow.toString()+')('+JSON.stringify(sample)+','+JSON.stringify(sessionId)+')');
}
module.exports={seed,verify};
