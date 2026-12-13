/** Only coordinates and a fixed cue kind cross into the guest. All state lives in a
 * dedicated isolated world. This script never looks up or dispatches to a page control. */
export const POINTER_WORLD = 1457;
// Chromium can keep delivering a latched trackpad gesture to the original guest,
// even after a native view covers it. The agent uses scrollBy, not wheel events.
export const RELEASE_WHEEL = `(() => {
  globalThis.__kilnWheel?.();
})()`;
export const GUARD_WHEEL = `(() => {
  if (globalThis.__kilnWheel) return;
  const stop = event => {event.preventDefault();event.stopImmediatePropagation()};
  const release = () => {
    removeEventListener('wheel',stop,{capture:true});
    removeEventListener('pagehide',release);
    delete globalThis.__kilnWheel;
  };
  globalThis.__kilnWheel = release;
  addEventListener('wheel', stop, {capture:true,passive:false});
  addEventListener('pagehide',release,{once:true});
})()`;
export type PointerCue = 'click' | 'move' | 'fill' | 'drag' | 'frame';
export const CLEAR_POINTER = `(() => {
  const previous = globalThis.__kilnPointer;
  if (!previous) return;
  clearTimeout(previous.timer);
  globalThis.removeEventListener?.('pagehide',previous.remove);
  previous.host.remove();
  delete globalThis.__kilnPointer;
})()`;

export function pointerCueScript(x: number, y: number, kind: PointerCue, held = true): string {
  return `(() => {
    const [x, y, kind] = ${JSON.stringify([x, y, kind])};
    if (!document.documentElement) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let cue = globalThis.__kilnPointer;
    if (!cue?.host.isConnected) {
      const host = document.createElement('div');
      host.setAttribute('aria-hidden', 'true');
      host.inert = true;
      host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;overflow:hidden!important;z-index:2147483647!important;contain:strict!important;';
      const shadow = host.attachShadow({ mode: 'closed' });
      const edge = document.createElement('div');
      edge.style.cssText = 'position:absolute;inset:0;pointer-events:none;border-radius:8px;opacity:.78;box-shadow:inset 0 0 18px #f78c4326,inset 0 0 5px #fa81552e';
      const line = document.createElement('div');
      line.style.cssText = 'position:absolute;inset:0;pointer-events:none;padding:1px;border-radius:inherit;background:linear-gradient(125deg,#ed6d2780,#ffb657c2,#ef7760a1,#ffae4c75,#ef717887);background-size:220% 220%;mask:linear-gradient(black 0 0) content-box,linear-gradient(black 0 0);mask-composite:exclude';
      edge.append(line); shadow.append(edge);
      if (!reduced) {
        line.animate([{backgroundPosition:'0% 50%'},{backgroundPosition:'100% 50%'}],{duration:6400,direction:'alternate',easing:'ease-in-out',iterations:Infinity});
        edge.animate([{opacity:.65},{opacity:.9}],{duration:2400,direction:'alternate',easing:'ease-in-out',iterations:Infinity});
      }
      const tip = document.createElement('div');
      tip.style.cssText = 'position:absolute;left:0;top:0;width:21px;height:24px;pointer-events:none;filter:drop-shadow(0 1px 1.5px #77300940);transform-origin:1px 1px';
      const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      arrow.setAttribute('width','21'); arrow.setAttribute('height','24');
      arrow.setAttribute('viewBox','0 0 21 24');
      arrow.style.transformOrigin='1px 1px';
      const path = document.createElementNS(arrow.namespaceURI,'path');
      path.setAttribute('d','M1 1L19 12.4 10 13.8 5.8 22Z');
      path.setAttribute('fill','#ef641f'); path.setAttribute('stroke','white');
      path.setAttribute('stroke-width','1.45'); path.setAttribute('stroke-linejoin','round');
      const name = document.createElement('span');
      name.textContent='Agent';
      name.style.cssText='position:absolute;display:block;color:white;background:linear-gradient(#e96121,#cf4811);box-shadow:inset 0 1px #ffffff38,0 2px 4px #79300d1c;padding:3px 8px;font:600 11.5px/15px system-ui,sans-serif;white-space:nowrap;pointer-events:none;letter-spacing:.1px';
      arrow.append(path); tip.append(arrow,name); shadow.append(tip);
      const ring = document.createElement('div');
      ring.style.cssText='position:absolute;pointer-events:none;width:28px;height:28px;border-radius:50%;border:2px solid #f07939;background:#ff9e4826;opacity:0';
      shadow.prepend(ring);
      document.documentElement.append(host);
      const remove = () => ${CLEAR_POINTER};
      globalThis.addEventListener?.('pagehide',remove,{once:true});
      cue = globalThis.__kilnPointer = { host, tip, ring, arrow, name, edge, remove };
    }
    clearTimeout(cue.timer);
    const {host,tip,ring,arrow,name,edge}=cue;
    edge.style.display=${held ? "'block'" : "'none'"};
    if (kind==='frame' || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) {
      tip.style.display='none';
      return;
    }
    tip.style.display='block';
    const left=x+74>innerWidth, above=y+46>innerHeight;
    arrow.style.transform='scale('+(left?-1:1)+','+(above?-1:1)+')';
    name.style.left=left?'-65px':'13px';
    name.style.top=above?'-36px':'16px';
    name.style.borderRadius=(above?(left?'10px 10px 2px 10px':'10px 10px 10px 2px'):(left?'10px 2px 10px 10px':'2px 10px 10px 10px'));
    const destination='translate('+(x-1)+'px,'+(y-1)+'px)';
    const from=getComputedStyle(tip).transform;
    for (const el of [host, tip, ring]) for (const anim of el.getAnimations()) anim.cancel();
    tip.style.transform=destination;
    const glide = reduced || from==='none' || kind==='drag' ? 0 : 195;
    if (glide) tip.animate([{transform:from},{transform:destination}],{duration:glide,easing:'cubic-bezier(.32,.04,.16,1)'});
    if (kind==='click'||kind==='fill') {
      ring.style.left=(x-16)+'px'; ring.style.top=(y-16)+'px';
      ring.animate([{opacity:1,transform:reduced?'none':'scale(.45)'},{opacity:0,transform:reduced?'none':'scale(1.6)'}],{duration:520,delay:glide,easing:'ease-out'});
      if (!reduced) {
        tip.animate([{scale:1},{scale:.86,offset:.38},{scale:1}],{duration:220,delay:glide,easing:'ease-out'});
        edge.animate([{opacity:1,boxShadow:'inset 0 0 22px #ff873b50'},{opacity:.8}],{duration:650,easing:'ease-out'});
      }
    }
    ${held ? '' : 'cue.timer=setTimeout(cue.remove,2500);'}
  })()`;
}
