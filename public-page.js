export function getPublicGalleryHTML(albums, totalViews, baseUrl) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>图库</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0f172a;color:#e2e8f0;min-height:100vh}
.header{text-align:center;padding:48px 20px 32px}
.header h1{font-size:28px;margin-bottom:8px}
.header p{color:#64748b;font-size:14px}
.header .stats{color:#64748b;font-size:13px;margin-top:6px;display:flex;justify-content:center;gap:12px}
.grid{max-width:1200px;margin:0 auto;padding:0 20px 60px;display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:20px}
.card{background:#1e293b;border-radius:12px;overflow:hidden;cursor:pointer;transition:transform .2s,border-color .2s;border:1px solid #334155;text-decoration:none;color:inherit;display:block}
.card:hover{transform:translateY(-4px);border-color:#3b82f6}
.card-cover{width:100%;aspect-ratio:16/9;background:#1e293b;display:flex;align-items:center;justify-content:center;overflow:hidden}
.card-cover img{width:100%;height:100%;object-fit:cover}
.card-cover .placeholder{color:#334155;font-size:32px}
.card-body{padding:14px 16px}
.card-body .name{font-size:15px;font-weight:600;margin-bottom:4px}
.card-body .meta{font-size:12px;color:#64748b}
.empty{text-align:center;padding:80px 20px;color:#64748b;font-size:16px;grid-column:1/-1}
</style></head>
<body>
<div class="header"><h1>🖼 图库</h1><p>公开图册</p><div class="stats"><span>共 ${albums.length} 个图册</span><span>总调用 ${totalViews} 次</span></div></div>
<div class="grid">${
    albums.length === 0
      ? '<div class="empty">暂无公开图册</div>'
      : albums.map(a => {
          const cover = a.cover || '';
          const key = a.alias || a.id;
          const href = baseUrl + '/album/' + key;
          return `<a class="card" href="${href}">
            <div class="card-cover">${
              cover
                ? `<img src="${baseUrl}/proxy?url=${encodeURIComponent(cover)}" loading="lazy" onerror="this.parentElement.innerHTML='<span class=placeholder>🖼</span>'">`
                : '<span class="placeholder">🖼</span>'
            }</div>
            <div class="card-body">
              <div class="name">${escHtml(a.name)}</div>
              <div class="meta">${a.image_count || 0} 张图片 · ${a.views || 0} 次调用</div>
            </div>
          </a>`;
        }).join('')
  }
</div>
</body></html>`;
}

export function getPublicAlbumHTML(album, images, baseUrl) {
  const albumKey = album.alias || album.id;
  const imagesJson = JSON.stringify(images.map(i => ({
    url: i.url, thumbnail: i.thumbnail, width: i.width, height: i.height,
    category: i.category, purity: i.purity, ratio_group: i.ratio_group,
  })));

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(album.name)} - 图库</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0f172a;color:#e2e8f0;min-height:100vh}
.header{display:flex;align-items:center;gap:12px;padding:20px;background:#1e293b;border-bottom:1px solid #334155;position:sticky;top:0;z-index:100}
.header a{color:#3b82f6;text-decoration:none;font-size:14px;padding:6px 12px;border:1px solid #3b82f6;border-radius:6px}
.header a:hover{background:#3b82f6;color:#fff}
.header h1{font-size:18px;flex:1}
.desc{font-size:13px;color:#94a3b8;margin-top:2px}
.filter-bar{display:flex;align-items:center;gap:8px;padding:10px 20px;background:#1e293b;border-bottom:1px solid #334155;flex-wrap:wrap}
.filter-bar select{background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:6px;padding:6px 10px;font-size:13px;outline:none;cursor:pointer}
.filter-bar select:hover{border-color:#3b82f6}
.filter-bar .count{font-size:13px;color:#64748b;margin-left:auto}
.hint-btn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:#334155;color:#94a3b8;font-size:14px;cursor:pointer;border:none;margin-left:8px;transition:.15s;vertical-align:middle;line-height:1}
.hint-btn:hover{background:#3b82f6;color:#fff}
.grid{max-width:1400px;margin:0 auto;padding:20px;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
.grid-item{position:relative;aspect-ratio:4/3;border-radius:8px;overflow:hidden;cursor:pointer;background:#1e293b;border:1px solid #334155;transition:border-color .15s}
.grid-item:hover{border-color:#3b82f6}
.grid-item img{width:100%;height:100%;object-fit:cover}
.grid-item .badge{position:absolute;bottom:6px;left:6px;background:rgba(0,0,0,.7);color:#94a3b8;font-size:10px;padding:2px 6px;border-radius:4px}
.empty{text-align:center;padding:80px 20px;color:#64748b;font-size:16px}
/* lightbox */
#lb{position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.92);z-index:9999;display:none;align-items:center;justify-content:center}
#lb.open{display:flex}
#lb img{max-width:100vw;max-height:100vh;object-fit:contain;transition:transform .2s;cursor:grab;touch-action:none}
#lb img.dragging{cursor:grabbing;transition:none}
#lb .lb-close{position:fixed;top:16px;right:20px;font-size:28px;color:#94a3b8;cursor:pointer;z-index:10;background:none;border:none;padding:8px}
#lb .lb-nav{position:fixed;top:50%;transform:translateY(-50%);font-size:36px;color:#64748b;cursor:pointer;padding:16px;background:none;border:none;z-index:10;transition:color .15s}
#lb .lb-nav:hover{color:#e2e8f0}
#lb .lb-prev{left:8px}
#lb .lb-next{right:8px}
#lb .lb-controls{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);display:flex;gap:8px;align-items:center;background:rgba(0,0,0,.7);padding:6px 14px;border-radius:20px}
#lb .lb-controls button{background:none;border:none;color:#94a3b8;font-size:18px;cursor:pointer;padding:2px 6px;transition:color .15s}
#lb .lb-controls button:hover{color:#e2e8f0}
#lb .lb-info{color:#94a3b8;font-size:13px;margin-left:8px}
/* modal */
.modal-overlay{position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.6);z-index:99999;display:flex;align-items:center;justify-content:center}
.modal-card{background:#1e293b;border-radius:12px;padding:24px;max-width:520px;width:90%;border:1px solid #334155;max-height:80vh;overflow-y:auto}
.modal-card h3{font-size:16px;margin-bottom:12px}
.modal-card label{display:block;font-size:12px;color:#94a3b8;margin-bottom:4px}
.url-row{display:flex;gap:8px;margin-top:4px;margin-bottom:8px}
.url-inp{flex:1;font-size:12px;padding:6px 8px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:6px;outline:none}
.url-inp:focus{border-color:#3b82f6}
.modal-card .btn{background:#334155;color:#e2e8f0;border:none;border-radius:6px;padding:6px 14px;cursor:pointer;font-size:13px;transition:.15s}
.modal-card .btn:hover{background:#475569}
.modal-card .btn-primary{background:#3b82f6;color:#fff}
.modal-card .btn-primary:hover{background:#2563eb}
.modal-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:16px}
</style></head>
<body>
<div class="header">
  <a href="${baseUrl}/">← 返回</a>
  <h1>${escHtml(album.name)}${album.description ? '<div class="desc">' + escHtml(album.description) + '</div>' : ''}</h1>
  <span class="count" style="font-size:13px;color:#64748b;white-space:nowrap">${images.length} 张 · ${album.views || 0} 次调用<button class="hint-btn" onclick="showHint()" title="调用示例">?</button></span>
</div>
<div class="filter-bar">
  <select id="filterCat" onchange="applyFilters()">
    <option value="">全部类别</option>
    <option value="pc">横屏</option>
    <option value="mobile">竖屏</option>
  </select>
  <select id="filterRatio" onchange="applyFilters()">
    <option value="">全部比例</option>
    <option value="square">方屏</option>
    <option value="standard">标准(4:3~16:9)</option>
    <option value="ultrawide">超宽(21:9)</option>
    <option value="superwide">带鱼屏</option>
    <option value="portrait">竖屏</option>
    <option value="tall">长竖屏</option>
    <option value="unknown">未知</option>
  </select>
  <select id="filterPurity" onchange="applyFilters()">
    <option value="">全部纯度</option>
    <option value="sfw">SFW</option>
    <option value="nsfw">NSFW</option>
    <option value="sketchy">Sketchy</option>
  </select>
  <span class="count"><span id="filteredCount">${images.length}</span> / ${images.length} 张</span>
</div>
${
  images.length === 0
    ? '<div class="empty">此图册暂无图片</div>'
    : `<div class="grid" id="imgGrid">${images.map((img, i) => {
        const thumb = img.thumbnail || img.url;
        const label = (img.category === 'pc' ? '横屏' : img.category === 'mobile' ? '竖屏' : img.category || '') + (img.purity && img.purity !== 'sfw' ? ' · ' + img.purity : '');
        return `<div class="grid-item" data-category="${img.category||''}" data-ratio="${img.ratio_group||''}" data-purity="${img.purity||''}" onclick="openLB(${i})">
          <img src="${baseUrl}/proxy?url=${encodeURIComponent(thumb)}" loading="lazy" onerror="this.style.display='none'">
          ${label ? '<div class="badge">' + label + '</div>' : ''}
        </div>`;
      }).join('')}</div>`
}
<div id="lb"><button class="lb-close" onclick="closeLB()">✕</button><button class="lb-nav lb-prev" onclick="prevLB()">‹</button><button class="lb-nav lb-next" onclick="nextLB()">›</button><img id="lbImg" src=""><div class="lb-controls"><button onclick="zoomOut()">🔍−</button><span style="color:#94a3b8;font-size:12px" id="lbZoom">100%</span><button onclick="zoomIn()">🔍+</button><button onclick="lbRotate()">↻</button><button onclick="lbReset()">⟲</button><span class="lb-info" id="lbInfo"></span></div></div>
<script>
const _imgs=${imagesJson};
let _idx=0,_zoom=1,_rot=0,_dx=0,_dy=0,_drag=false,_sx=0,_sy=0;
function openLB(i){_idx=i;const img=_imgs[i];_zoom=1;_rot=0;_dx=0;_dy=0;document.getElementById('lb').className='lb open';const lbImg=document.getElementById('lbImg');lbImg.src='${baseUrl}/proxy?url='+encodeURIComponent(img.url);updateLBInfo()}
function closeLB(){document.getElementById('lb').className='lb'}
function prevLB(){if(_idx>0){_idx--;_zoom=1;_rot=0;_dx=0;_dy=0;const img=_imgs[_idx];document.getElementById('lbImg').src='${baseUrl}/proxy?url='+encodeURIComponent(img.url);updateLBInfo()}}
function nextLB(){if(_idx<_imgs.length-1){_idx++;_zoom=1;_rot=0;_dx=0;_dy=0;const img=_imgs[_idx];document.getElementById('lbImg').src='${baseUrl}/proxy?url='+encodeURIComponent(img.url);updateLBInfo()}}
function updateLBInfo(){const img=_imgs[_idx];document.getElementById('lbInfo').textContent=(_idx+1)+'/'+_imgs.length+(img.width?' | '+img.width+'\u00d7'+img.height:'')+(img.purity&&img.purity!=='sfw'?' | '+img.purity:'');document.getElementById('lbZoom').textContent=Math.round(_zoom*100)+'%';const el=document.getElementById('lbImg');el.style.transform='translate('+_dx+'px,'+_dy+'px) scale('+_zoom+') rotate('+_rot+'deg)'}
function zoomIn(){_zoom=Math.min(5,_zoom+0.25);_dx=0;_dy=0;updateLBInfo()}
function zoomOut(){_zoom=Math.max(0.25,_zoom-0.25);_dx=0;_dy=0;updateLBInfo()}
function lbRotate(){_rot=(_rot+90)%360;updateLBInfo()}
function lbReset(){_zoom=1;_rot=0;_dx=0;_dy=0;updateLBInfo()}
document.addEventListener('keydown',function(e){if(document.getElementById('lb').className!=='lb open')return;if(e.key==='Escape')closeLB();if(e.key==='ArrowLeft')prevLB();if(e.key==='ArrowRight')nextLB();if(e.key==='+'||e.key==='=')zoomIn();if(e.key==='-')zoomOut();if(e.key==='r'||e.key==='R')lbRotate();if(e.key==='0')lbReset()});
document.getElementById('lbImg').addEventListener('mousedown',function(e){_drag=true;_sx=e.clientX-_dx;_sy=e.clientY-_dy;this.classList.add('dragging');e.preventDefault()});
document.addEventListener('mousemove',function(e){if(!_drag)return;_dx=e.clientX-_sx;_dy=e.clientY-_sy;const el=document.getElementById('lbImg');if(el)el.style.transform='translate('+_dx+'px,'+_dy+'px) scale('+_zoom+') rotate('+_rot+'deg)'});
document.addEventListener('mouseup',function(){if(_drag){_drag=false;const el=document.getElementById('lbImg');if(el)el.classList.remove('dragging')}});
document.getElementById('lbImg').addEventListener('touchstart',function(e){if(e.touches.length===1){_drag=true;_sx=e.touches[0].clientX-_dx;_sy=e.touches[0].clientY-_dy;this.classList.add('dragging')}},{passive:true});
document.addEventListener('touchmove',function(e){if(!_drag||e.touches.length!==1)return;_dx=e.touches[0].clientX-_sx;_dy=e.touches[0].clientY-_sy;const el=document.getElementById('lbImg');if(el)el.style.transform='translate('+_dx+'px,'+_dy+'px) scale('+_zoom+') rotate('+_rot+'deg)'},{passive:true});
document.addEventListener('touchend',function(){if(_drag){_drag=false;const el=document.getElementById('lbImg');if(el)el.classList.remove('dragging')}});
function applyFilters(){const cat=document.getElementById('filterCat').value;const rat=document.getElementById('filterRatio').value;const pur=document.getElementById('filterPurity').value;let visible=0;document.querySelectorAll('#imgGrid .grid-item').forEach(el=>{const ok=(!cat||el.dataset.category===cat)&&(!rat||el.dataset.ratio===rat)&&(!pur||el.dataset.purity===pur);el.style.display=ok?'':'none';if(ok)visible++});document.getElementById('filteredCount').textContent=visible}
function showHint(){const base='${baseUrl}';const key='${albumKey}';function filt(){const c=document.getElementById('filterCat').value;const r=document.getElementById('filterRatio').value;let s='';if(c)s+='&category='+c;if(r)s+='&ratio_group='+r;return s}const h=document.createElement('div');h.innerHTML='<div class="modal-overlay" onclick="if(event.target===this)this.remove()"><div class="modal-card"><h3>\uD83D\uDCCE 调用示例</h3>'
+'<label>列出图册所有图片（JSON）</label><div class="url-row"><input class="inp url-inp" readonly value="'+base+'/api/albums/'+key+'" id="hint1"><button class="btn btn-primary cp-btn" onclick="var i=document.getElementById(\\'hint1\\');i.select();navigator.clipboard?.writeText(i.value);this.textContent=\\'\u2713\\';setTimeout(()=>this.textContent=\\'复制\\',1500)">复制</button></div>'
+'<label>JSON — 随机一张图</label><div class="url-row"><input class="inp url-inp" readonly value="'+base+'/random?album='+key+'" id="hint2"><button class="btn btn-primary cp-btn" onclick="var i=document.getElementById(\\'hint2\\');i.select();navigator.clipboard?.writeText(i.value);this.textContent=\\'\u2713\\';setTimeout(()=>this.textContent=\\'复制\\',1500)">复制</button></div>'
+'<label>302 直接跳转随机一张图</label><div class="url-row"><input class="inp url-inp" readonly value="'+base+'/random?album='+key+'&redirect=1" id="hint3"><button class="btn btn-primary cp-btn" onclick="var i=document.getElementById(\\'hint3\\');i.select();navigator.clipboard?.writeText(i.value);this.textContent=\\'\u2713\\';setTimeout(()=>this.textContent=\\'复制\\',1500)">复制</button></div>'
+'<label>当前筛选状态下的 JSON</label><div class="url-row"><input class="inp url-inp" readonly value="'+base+'/random?album='+key+'" id="hint4"><button class="btn btn-primary cp-btn" onclick="var i=document.getElementById(\\'hint4\\');i.select();navigator.clipboard?.writeText(i.value);this.textContent=\\'\u2713\\';setTimeout(()=>this.textContent=\\'复制\\',1500)">复制</button></div>'
+'<label>当前筛选状态下的 302 跳转</label><div class="url-row"><input class="inp url-inp" readonly value="'+base+'/random?album='+key+'&redirect=1" id="hint5"><button class="btn btn-primary cp-btn" onclick="var i=document.getElementById(\\'hint5\\');i.select();navigator.clipboard?.writeText(i.value);this.textContent=\\'\u2713\\';setTimeout(()=>this.textContent=\\'复制\\',1500)">复制</button></div>'
+'<div class="modal-actions"><button class="btn" onclick="this.closest(\\'.modal-overlay\\').remove()">关闭</button></div></div></div>';document.body.appendChild(h.firstElementChild);const upd=()=>{const q=filt();document.getElementById('hint4').value=base+'/random?album='+key+q;document.getElementById('hint5').value=base+'/random?album='+key+q+'&redirect=1'};document.getElementById('filterCat').addEventListener('change',upd);document.getElementById('filterRatio').addEventListener('change',upd);upd()}
</script>
</body></html>`;
}

function escHtml(s) {
  if (!s) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
