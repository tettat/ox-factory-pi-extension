'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = name => input => ipcRenderer.invoke('desktop:' + name, input);
const subscribe=channel=>fn=>{if(typeof fn!=='function')throw new TypeError('listener');const cb=(_e,v)=>fn(v);ipcRenderer.on(channel,cb);return ()=>ipcRenderer.removeListener(channel,cb);};
contextBridge.exposeInMainWorld('oxDesktop', {
  version: 1,
  accounts:{quota:call('accounts.quota'),profiles:call('accounts.profiles'),login:call('accounts.login'),setDefault:call('accounts.setDefault'),profileQuota:call('accounts.profileQuota'),
    binding:call('accounts.binding'),switch:call('accounts.switch'),setFollow:call('accounts.setFollow'),
    factoryStatus:call('accounts.factoryStatus'),switchFactory:call('accounts.switchFactory')},
  projectHome:{add:call('projectHome.add')},
  approvals:{onRequest:subscribe('desktop:approval'),reply:call('approvals.reply'),rules:call('approvals.rules'),revoke:call('approvals.revoke')},
  chatImages:{stage:call('chatImages.stage'),discard:call('chatImages.discard'),drafts:call('chatImages.drafts')},
  tools:{list:call('tools.list'),call:call('tools.call'),onEvent:subscribe('desktop:tool-event')},
  workspace:{browser:call('workspace.browser'),onBrowser:subscribe('desktop:browser'),pickFolder:call('workspace.folder'),
    fileAccess:call('workspace.fileAccess'),configureFileAccess:call('workspace.configureFileAccess'),
    // PDF rendering is hosted by main in a separate, preload-free WebContentsView.
    pdf:call('workspace.pdf'),
    restoreLayout:()=>ipcRenderer.invoke('desktop:workspace.restoreLayout'),
    rememberLayout:i=>ipcRenderer.send('desktop:layout.remember',i),flushLayout:i=>ipcRenderer.sendSync('desktop:layout.flush',i),
    publish:call('workspace.publish'),reply:call('workspace.reply')},
  service:{status:()=>ipcRenderer.invoke('desktop:service.status'),start:()=>ipcRenderer.invoke('desktop:service.start'),
    recover:()=>ipcRenderer.invoke('desktop:service.recover'),
    restart:()=>ipcRenderer.invoke('desktop:service.restart'),pair:()=>ipcRenderer.invoke('desktop:service.pair')},
  providers: { list: () => ipcRenderer.invoke('desktop:providers'), check: call('check'),models:call('models'),configure:call('configure') },
  library:{list:call('library.list'),get:call('library.get'),live:call('library.live'),assignedTasks:call('library.assignedTasks'),assignedTaskDetail:call('library.assignedTaskDetail'),chooseSource:()=>ipcRenderer.invoke('desktop:library.choose'),branch:call('library.branch'),
    status:call('library.status'),talk:call('library.talk'),receipt:call('library.receipt'),
    modelSwitchStatus:call('library.modelSwitchStatus'),modelSwitch:call('library.modelSwitch'),queueControl:call('library.queueControl'),
    refreshUnread:call('library.refreshUnread'),markRead:call('library.markRead')},
  window:{minimize:()=>ipcRenderer.invoke('desktop:window.minimize'),toggleMaximize:()=>ipcRenderer.invoke('desktop:window.toggleMaximize'),
    close:()=>ipcRenderer.invoke('desktop:window.close'),getState:()=>ipcRenderer.invoke('desktop:window.state'),
    onState:fn=>{if(typeof fn!=='function')throw new TypeError('listener');const cb=(_e,v)=>fn({maximized:Boolean(v.maximized)});ipcRenderer.on('desktop:window-state',cb);return ()=>ipcRenderer.removeListener('desktop:window-state',cb);}},
  sessions: {
    list: call('list'), get: call('get'), create: call('create'), archive: call('archive'), send: call('send'),
    configure:call('configureSession'),setEffort:call('setEffort'),
    onChange: fn => {
      if (typeof fn !== 'function') throw new TypeError('listener');
      const listener = (_event, data) => fn({ sessionId: data.sessionId, operationId: data.operationId });
      ipcRenderer.on('desktop:change', listener);
      return () => ipcRenderer.removeListener('desktop:change', listener);
    }
  }
});
