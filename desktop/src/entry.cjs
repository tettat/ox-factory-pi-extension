'use strict';
const {app}=require('electron');
if(app.commandLine.hasSwitch('factory-drain-accounts-v1')){
  require('./service/codex-drain.cjs').run(app).then(()=>app.exit(0),()=>app.exit(1));
}else if(app.commandLine.hasSwitch('factory-account-v1')){
  require('./service/codex-transfer-host.cjs').runHost(app,app.commandLine.getSwitchValue('factory-account-v1')).then(()=>app.exit(0),()=>app.exit(1));
}else if(app.commandLine.hasSwitch('factory-core-v1'))require('./service/background.cjs').boot();
else module.exports=require('./desktop-shell.cjs');
