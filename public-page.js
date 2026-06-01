export function getPublicGalleryHTML(albums, baseUrl) {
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
<div class="header"><h1>🖼 图库</h1><p>公开图册</p></div>
<div class="grid">${
    albums.length === 0
      ? '<div class="empty">暂无公开图册</div>'
      : albums.map(a => {
          const cover = a.cover || '';
          const href = baseUrl + '/album/' + a.id;
          return `<a class="card" href="${href}">
            <div class="card-cover">${
              cover
                ? `<img src="${baseUrl}/proxy?url=${encodeURIComponent(cover)}" loading="lazy" onerror="this.parentElement.innerHTML='<span class=placeholder>🖼</span>'">`
                : '<span class="placeholder">🖼</span>'
            }</div>
            <div class="card-body">
              <div class="name">${escHtml(a.name)}</div>
              <div class="meta">${a.image_count || 0} 张图片</div>
            </div>
          </a>`;
        }).join('')
  }
</div>
</body></html>`;
}

export function getPublicAlbumHTML(album, images, baseUrl) {
  const imagesJson = JSON.stringify(images.map(i => ({
    url: i.url, thumbnail: i.thumbnail, width: i.width, height: i.height, category: i.category, purity: i.purity,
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
.grid{max-width:1400px;margin:0 auto;padding:20px;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
.grid-item{position:relative;aspect-ratio:4/3;border-radius:8px;overflow:hidden;cursor:pointer;background:#1e293b;border:1px solid #334155;transition:border-color .15s}
.grid-item:hover{border-color:#3b82f6}
.grid-item img{width:100%;height:100%;object-fit:cover}
.grid-item .badge{position:absolute;bottom:6px;left:6px;background:rgba(0,0,0,.7);color:#94a3b8;font-size:10px;padding:2px 6px;border-radius:4px}
.empty{text-align:center;padding:80px 20px;color:#64748b;font-size:16px}
/* lightbox */
#lb{position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.92);z-index:9999;display:none;align-items:center;justify-content:center}
#lb.open{display:flex}
#lb img{max-width:95vw;max-height:95vh;object-fit:contain;transition:transform .15s}
#lb .lb-close{position:fixed;top:16px;right:20px;font-size:28px;color:#94a3b8;cursor:pointer;z-index:10;background:none;border:none;padding:8px}
#lb .lb-nav{position:fixed;top:50%;transform:translateY(-50%);font-size:36px;color:#64748b;cursor:pointer;padding:16px;background:none;border:none;z-index:10;transition:color .15s}
#lb .lb-nav:hover{color:#e2e8f0}
#lb .lb-prev{left:8px}
#lb .lb-next{right:8px}
#lb .lb-info{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);color:#94a3b8;font-size:13px;background:rgba(0,0,0,.7);padding:6px 14px;border-radius:20px}
</style></head>
<body>
<div class="header">
  <a href="${baseUrl}/">← 返回</a>
  <h1>${escHtml(album.name)}</h1>
  <span style="font-size:13px;color:#64748b">${images.length} 张</span>
</div>
${
  images.length === 0
    ? '<div class="empty">此图册暂无图片</div>'
    : `<div class="grid">${images.map((img, i) => {
        const thumb = img.thumbnail || img.url;
        const label = (img.category || '') + (img.purity && img.purity !== 'sfw' ? ' · ' + img.purity : '');
        return `<div class="grid-item" onclick="openLB(${i})">
          <img src="${baseUrl}/proxy?url=${encodeURIComponent(thumb)}" loading="lazy" onerror="this.style.display='none'">
          ${label ? '<div class="badge">' + label + '</div>' : ''}
        </div>`;
      }).join('')}</div>`
}
<div id="lb"><button class="lb-close" onclick="closeLB()">✕</button><button class="lb-nav lb-prev" onclick="prevLB()">‹</button><button class="lb-nav lb-next" onclick="nextLB()">›</button><img id="lbImg" src=""><div class="lb-info" id="lbInfo"></div></div>
<script>
const _imgs=${imagesJson};
let _idx=0;
function openLB(i){_idx=i;const img=_imgs[i];document.getElementById('lb').className='lb open';document.getElementById('lbImg').src='${baseUrl}/proxy?url='+encodeURIComponent(img.url);updateLBInfo()}
function closeLB(){document.getElementById('lb').className='lb'}
function prevLB(){if(_idx>0){_idx--;const img=_imgs[_idx];document.getElementById('lbImg').src='${baseUrl}/proxy?url='+encodeURIComponent(img.url);updateLBInfo()}}
function nextLB(){if(_idx<_imgs.length-1){_idx++;const img=_imgs[_idx];document.getElementById('lbImg').src='${baseUrl}/proxy?url='+encodeURIComponent(img.url);updateLBInfo()}}
function updateLBInfo(){const info=_idx+1+'/'+_imgs.length+(_imgs[_idx].width?' | '+_imgs[_idx].width+'×'+_imgs[_idx].height:'');document.getElementById('lbInfo').textContent=info}
document.addEventListener('keydown',function(e){if(document.getElementById('lb').className!=='lb open')return;if(e.key==='Escape')closeLB();if(e.key==='ArrowLeft')prevLB();if(e.key==='ArrowRight')nextLB()});
</script>
</body></html>`;
}

function escHtml(s) {
  if (!s) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
