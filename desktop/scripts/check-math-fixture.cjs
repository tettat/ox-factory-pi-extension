'use strict';
// Test actual Chromium layout and literal code, not a screenshot of raw LaTeX.
const sample=String.raw`行内 $x^{2}$，另一种 \(a+b\)。

$$
\frac{1}{2}
$$

\[y=\sqrt{4}\]`+'\n\n价格 $12.50；行内代码 '+String.fromCharCode(96)+'$notmath$'+String.fromCharCode(96)+'。';
async function verify(win,id){
  const script=async name=>{const root=document.getElementById(name),end=Date.now()+6500;
    while(!root?.querySelector('math mfrac,.katex-html .mfrac')){if(Date.now()>end)throw Error('fraction did not typeset: '+name);await new Promise(r=>setTimeout(r,40));}
    const visible=n=>{const r=n.getBoundingClientRect();return r.width>2&&r.height>4;};
    if(![...root.querySelectorAll('.katex,math')].some(visible)||!root.querySelector('msup,.msupsub')||!root.querySelector('msqrt,.sqrt'))throw Error('missing visible script or root: '+name);
    const fraction=root.querySelector('.katex-html .mfrac, math mfrac');
    if(!visible(fraction)||!root.querySelector('.md-math-block,.katex-display,math[display="block"]'))throw Error('collapsed fraction or missing block layout: '+name);
    const bar=fraction.querySelector('.frac-line');if(bar&&bar.getBoundingClientRect().width<2)throw Error('fraction bar collapsed: '+name);
    if(!root.textContent.includes('$12.50')||![...root.querySelectorAll('code')].some(n=>n.textContent==='$notmath$'&&!n.querySelector('math,.katex')))throw Error('math swallowed literal text: '+name);
  };return win.webContents.executeJavaScript('('+script.toString()+')('+JSON.stringify(id)+')');
}
module.exports={sample,verify};
