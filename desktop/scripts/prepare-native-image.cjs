'use strict';
exports.default=async context=>{
  if(context.electronPlatformName==='win32')require('./build-native-image.cjs').buildNativeImage({projectRoot:context.appDir});
};
