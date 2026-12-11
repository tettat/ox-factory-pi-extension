// Portable protocol only. Authentication remains in createDeviceTools / runtime.
import {Fault,fields,string} from './protocol.mjs';
export const CONTROL_ACTIONS=['control.status','control.apps','control.screens','control.open','control.close','control.capture','control.tap','control.swipe','control.key','control.text'];
const fail=()=>{throw new Fault('CONTROL_PAYLOAD_INVALID');};
export function validateControl(action,b) {
  if(!CONTROL_ACTIONS.includes(action))fail();
  if(['control.status','control.apps','control.screens'].includes(action)){fields(b,[]);return {};}
  if(action==='control.open'){fields(b,['package']);if(typeof b.package!=='string'||b.package.length>160||!b.package.match(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/))fail();return {package:b.package};}
  const input=['control.tap','control.swipe','control.key','control.text'].includes(action);
  fields(b,['screen',...(input?['frame']:[]),...(action==='control.tap'?['x','y']:action==='control.swipe'?['x','y','x2','y2','durationMs']:action==='control.key'?['key']:action==='control.text'?['text']:[])]);
  if(typeof b.screen!=='string'||!/^screen_[a-f0-9]{32}$/.test(b.screen))fail();
  if(input&&(typeof b.frame!=='string'||!/^frame_[a-f0-9]{32}$/.test(b.frame)))fail();
  if(['control.tap','control.swipe'].includes(action))for(const k of (action==='control.tap'?['x','y']:['x','y','x2','y2']))if(!Number.isInteger(b[k])||b[k]<0||b[k]>(k.startsWith('x')?719:1279))fail();
  if(action==='control.swipe'&&(!Number.isInteger(b.durationMs)||b.durationMs<100||b.durationMs>1500))fail();
  if(action==='control.key'&&!['back','enter','delete','tab'].includes(b.key))fail();
  if(action==='control.text'&&(typeof b.text!=='string'||b.text.length>500||!/[\x20-\x7e]/.test(b.text)||/[^\x20-\x7e]/.test(b.text)||b.text.includes('%')))fail();
  return {...b};
}
