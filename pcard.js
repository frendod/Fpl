/* pcard.js — pcard-2026-12-17a
 *
 * Opens a player's score card in a pop-up on any page, without leaving it.
 *
 * Any <a class="plink" href="index.html?player=ID"> becomes a pop-up trigger.
 * The card itself is index.html running in embed mode (?embed=1), inside a
 * full-screen transparent iframe: index.html shows only its score card and
 * its own scrim, so the card looks and behaves exactly as it does there.
 *
 * The frame is kept after the first card: later taps send it a message and
 * the card opens at once instead of booting the app again.
 *
 * Messages (same origin only):
 *   page  -> frame  {type:'fplrock-card-open', pid}
 *   frame -> page   {type:'fplrock-card-ready'|'fplrock-card-fail'|'fplrock-card-close'}
 *
 * Ctrl/Cmd/Shift-click and middle-click still follow the link to index.html.
 */
(function(){
  'use strict';
  var frame=null, ready=false, pending=null, loader=null, timer=null;

  var css=document.createElement('style');
  css.textContent=
    '.pcard-frame{position:fixed;inset:0;width:100%;height:100%;border:0;z-index:9999;'
   +'background:transparent;color-scheme:normal}'
   +'.pcard-frame[hidden]{display:none!important}'
   +'.pcard-load{position:fixed;inset:0;z-index:9998;display:flex;align-items:center;justify-content:center;'
   +'background:rgba(8,11,16,.72);backdrop-filter:blur(3px)}'
   +'.pcard-load[hidden]{display:none!important}'
   +'.pcard-load span{background:#10151c;color:#fff;border:1px solid rgba(255,255,255,.18);border-radius:10px;'
   +'padding:12px 18px;font:600 13px/1.2 Arial,Helvetica,sans-serif;letter-spacing:.04em}';
  document.head.appendChild(css);

  function lang(){
    var l=(document.documentElement.lang||'').toLowerCase();
    try{ l=l||localStorage.getItem('fplLang')||''; }catch(e){}
    return l.indexOf('es')===0?'es':'en';
  }
  function showLoader(on){
    if(!loader){
      loader=document.createElement('div');
      loader.className='pcard-load';
      loader.innerHTML='<span></span>';
      loader.addEventListener('click',close);
      document.body.appendChild(loader);
    }
    loader.firstChild.textContent=lang()==='es'?'Cargando ficha…':'Loading player…';
    loader.hidden=!on;
  }
  function close(){
    clearTimeout(timer);
    showLoader(false);
    if(frame)frame.hidden=true;
    document.body.style.overflow='';
    pending=null;
  }
  function fail(href){
    close();
    if(href)location.href=href;   // fall back to the full page
  }
  function open(pid,href){
    document.body.style.overflow='hidden';
    clearTimeout(timer);
    // Slow network or a broken boot: give up after 25s and go to the page.
    timer=setTimeout(function(){ fail(href); },25000);
    if(frame&&ready){
      pending={pid:pid,href:href};
      showLoader(true);
      frame.contentWindow.postMessage({type:'fplrock-card-open',pid:pid},location.origin);
      return;
    }
    pending={pid:pid,href:href};
    showLoader(true);
    if(!frame){
      frame=document.createElement('iframe');
      frame.className='pcard-frame';
      frame.title='Player score card';
      frame.setAttribute('allowtransparency','true');
      frame.hidden=true;
      frame.src='index.html?embed=1&player='+encodeURIComponent(pid);
      document.body.appendChild(frame);
    }
  }

  window.addEventListener('message',function(e){
    if(e.origin!==location.origin||!frame||e.source!==frame.contentWindow||!e.data)return;
    var t=e.data.type;
    if(t==='fplrock-card-ready'){
      ready=true; clearTimeout(timer); showLoader(false);
      if(pending){ pending=null; }
      frame.hidden=false;
      try{ frame.focus(); }catch(err){}
    }else if(t==='fplrock-card-fail'){
      ready=true;
      fail(pending&&pending.href);
    }else if(t==='fplrock-card-close'){
      close();
    }
  });
  document.addEventListener('keydown',function(e){
    if(e.key==='Escape'&&((frame&&!frame.hidden)||(loader&&!loader.hidden)))close();
  });

  document.addEventListener('click',function(e){
    if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    var a=e.target.closest&&e.target.closest('a.plink');
    if(!a)return;
    var m=/[?&]player=(\d+)/.exec(a.getAttribute('href')||'');
    if(!m)return;
    e.preventDefault();
    open(m[1],a.href);
  });
})();
