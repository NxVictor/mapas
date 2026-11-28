(()=>{'use strict';
const $=id=>document.getElementById(id);
const locations={
  'Lambayeque':[-6.704,-79.908],
  'Mochumí':[-6.54778,-79.865],
  'Túcume':[-6.510152,-79.859588],
  'Íllimo':[-6.474021,-79.855127],
  'Pacora':[-6.428889,-79.838889],
  'Mórrope':[-6.540375,-80.015366]
};
// Un color por localidad: se distinguen entre sí y sobre calles o satélite.
const COLORS={'Lambayeque':'#15803d','Mochumí':'#2563eb','Túcume':'#c2410c','Íllimo':'#7c3aed','Pacora':'#be185d','Mórrope':'#0e7490'};
const colorOf=loc=>COLORS[loc]||'#475569';
const CATEGORY_LABEL={referencia:'Referencia',acceso:'Acceso',servicio:'Servicio',otro:'Otro'};
const store={get(k){try{return localStorage.getItem(k);}catch(_){return null;}},set(k,v){try{localStorage.setItem(k,v);}catch(_){}}};

const map=L.map('map',{zoomControl:false,preferCanvas:false}).setView(locations.Lambayeque,14);
L.control.zoom({position:'bottomright'}).addTo(map);

// ---------- Capas base: calles (OpenStreetMap) o satélite (Esri World Imagery) ----------
const OSM_ATTR='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const ESRI_ATTR='Imágenes &copy; <a href="https://www.esri.com/">Esri</a>, Maxar, Earthstar Geographics y la comunidad de usuarios SIG';
const bases={
  calles:L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:OSM_ATTR}),
  satelite:L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',{maxZoom:19,maxNativeZoom:19,attribution:ESRI_ATTR}),
    // Nombres de calles sobre la foto, para orientarse.
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',{maxZoom:19,opacity:.85})
  ])
};
let currentBase=null;
function setBase(name){
  if(!bases[name])name='calles';
  if(currentBase)map.removeLayer(bases[currentBase]);
  bases[name].addTo(map);currentBase=name;
  document.body.classList.toggle('base-satelite',name==='satelite');
  if(name==='satelite')haloLayers.addTo(map);else map.removeLayer(haloLayers);
  if(typeof applySelectionStyles==='function'&&territories.length)applySelectionStyles();
  document.querySelectorAll('.layer-switch button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.base===name)));
  store.set('mapa-base',name);
}
document.querySelectorAll('.layer-switch button').forEach(b=>b.addEventListener('click',()=>setBase(b.dataset.base)));

let territories=[],points=[],siteKey='',tokenWidget=null,pickMode=false,selectedLatLng=null,tempMarker=null,liveSocket=null,myLocation=null;
let selectedId=null;
// Halo blanco bajo cada contorno: solo en satélite, para que se vea sobre la foto.
map.createPane('halos').style.zIndex='390'; // debajo de los territorios (400)
const haloLayers=L.layerGroup();
const territoryLayers=L.featureGroup().addTo(map), pointLayers=L.layerGroup().addTo(map);
const haloMap=new Map();
const territoryMap=new Map();
let lastData='';
setBase(store.get('mapa-base')||'calles');
const showHint=(text)=>{$('mapHint').textContent=text;};
function makeEl(tag,cls,content){const el=document.createElement(tag);if(cls)el.className=cls;if(content!==undefined)el.textContent=content;return el;}
function coordStr(ll){return `${ll.lat.toFixed(6)}, ${ll.lng.toFixed(6)}`;}

// ---------- Panel inferior deslizable (celular) ----------
const mobileQuery=window.matchMedia('(max-width:760px)');
function setSheet(open){
  $('sidebar').classList.toggle('open',open);
  $('sheetHandle').setAttribute('aria-expanded',String(open));
}
const closeMobile=()=>{if(mobileQuery.matches)setSheet(false);};
(()=>{
  const handle=$('sheetHandle'),sheet=$('sidebar');
  let startY=null,moved=0,wasOpen=false;
  handle.addEventListener('pointerdown',e=>{startY=e.clientY;moved=0;wasOpen=sheet.classList.contains('open');sheet.classList.add('dragging');handle.setPointerCapture(e.pointerId);});
  handle.addEventListener('pointermove',e=>{
    if(startY===null)return;moved=e.clientY-startY;
    const peek=sheet.offsetHeight-handle.offsetHeight;
    const base=wasOpen?0:peek;
    sheet.style.transform=`translateY(${Math.min(peek,Math.max(0,base+moved))}px)`;
  });
  const end=()=>{
    if(startY===null)return;startY=null;sheet.classList.remove('dragging');sheet.style.transform='';
    if(Math.abs(moved)<8)setSheet(!wasOpen);       // toque: alternar
    else setSheet(moved<0);                        // arrastre: arriba abre, abajo cierra
  };
  handle.addEventListener('pointerup',end);handle.addEventListener('pointercancel',end);
  handle.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setSheet(!sheet.classList.contains('open'));}});
})();

// ---------- Estilos de territorios y selección ----------
function styleFor(t){
  const c=colorOf(t.locality);
  if(!selectedId)return {color:c,weight:3,opacity:.95,fillColor:c,fillOpacity:.16};
  if(t.id===selectedId)return {color:c,weight:5,opacity:1,fillColor:c,fillOpacity:currentBase==='satelite'?.22:.3};
  return {color:c,weight:2,opacity:.35,fillColor:c,fillOpacity:.05};
}
function haloStyle(t){
  const dim=!!selectedId&&t.id!==selectedId;
  return {color:'#fff',weight:t.id===selectedId?10:7,opacity:dim?.25:.9,fill:false,interactive:false};
}
function applySelectionStyles(){
  for(const t of territories){
    const layer=territoryMap.get(t.id);if(!layer)continue;
    layer.setStyle(styleFor(t));
    haloMap.get(t.id)?.setStyle(haloStyle(t));
    const el=layer.getLayers()[0]?.getTooltip()?.getElement();
    if(el)el.classList.toggle('dimmed',!!selectedId&&t.id!==selectedId);
    if(t.id===selectedId)layer.bringToFront();
  }
  document.querySelectorAll('.territory-item').forEach(b=>{
    const on=b.dataset.id===selectedId;b.classList.toggle('active',on);b.setAttribute('aria-current',on?'true':'false');
  });
  const t=territories.find(x=>x.id===selectedId);
  $('selectionBar').hidden=!t;
  if(t){$('selectionText').textContent=`Territorio #${t.number} · ${t.locality}`;$('selectionBar').style.setProperty('--c',colorOf(t.locality));}
}
function selectTerritory(id,{fit=true}={}){
  selectedId=id;applySelectionStyles();
  const t=territories.find(x=>x.id===id);
  if(t)history.replaceState(null,'',`#territorio-${t.number}`);
  const layer=territoryMap.get(id);
  if(fit&&layer)map.fitBounds(layer.getBounds(),{padding:[56,56],maxZoom:18});
  closeMobile();
}
function clearSelection(){
  if(!selectedId)return;selectedId=null;applySelectionStyles();
  history.replaceState(null,'',location.pathname+location.search);
}
$('clearSelection').addEventListener('click',clearSelection);
function showPoint(p){map.setView([p.lat,p.lng],17);closeMobile();}

// ---------- Leyenda de localidades ----------
function renderLegend(list){
  const used=[...new Set(list.map(t=>t.locality))];
  const box=$('legend');box.replaceChildren();box.hidden=used.length<1;
  for(const loc of used){
    const row=makeEl('span','legend-item');const sw=makeEl('i');sw.style.background=colorOf(loc);
    row.append(sw,document.createTextNode(loc));box.append(row);
  }
}

function render(){
  territoryLayers.clearLayers();pointLayers.clearLayers();haloLayers.clearLayers();territoryMap.clear();haloMap.clear();
  const sel=$('locality').value,cat=$('categoryFilter').value;
  const visibleT=territories.filter(t=>sel==='all'||t.locality===sel);
  if(selectedId&&!visibleT.some(t=>t.id===selectedId))selectedId=null;
  const list=$('territoryList');list.replaceChildren();
  $('countTerritories').textContent=String(visibleT.length);
  if(!visibleT.length)list.append(makeEl('p','empty',territories.length?'No hay territorios publicados en esta localidad.':'Aún no se han publicado territorios.'));
  for(const t of visibleT){
    let layer;
    try{layer=L.geoJSON({type:'Feature',geometry:t.geometry,properties:{}},{
      style:()=>styleFor(t),
      onEachFeature:(_,l)=>{
        const label=makeEl('span','territory-label',`${t.number}`);label.style.setProperty('--c',colorOf(t.locality));
        l.bindTooltip(label,{permanent:true,direction:'center',className:'territory-tooltip',interactive:false});
        l.on('click',e=>{if(pickMode)return;L.DomEvent.stopPropagation(e);selectTerritory(t.id,{fit:selectedId!==t.id});});
      }
    }).addTo(territoryLayers);}catch(_){continue;}
    territoryMap.set(t.id,layer);
    haloMap.set(t.id,L.geoJSON({type:'Feature',geometry:t.geometry,properties:{}},{style:()=>haloStyle(t),interactive:false,pane:'halos'}).addTo(haloLayers));
    const b=makeEl('button','territory-item');b.type='button';b.dataset.id=t.id;b.style.setProperty('--c',colorOf(t.locality));
    b.append(makeEl('span','territory-number',String(t.number)));
    const d=makeEl('div');d.append(makeEl('b','',`Territorio #${t.number}`),makeEl('small','',t.locality));
    b.append(d,makeEl('span','item-arrow','›'));b.addEventListener('click',()=>selectTerritory(t.id));list.append(b);
  }
  renderLegend(visibleT);
  const visibleP=points.filter(p=>(cat==='all'||p.category===cat) && (sel==='all'||Math.hypot(p.lat-locations[sel][0],p.lng-locations[sel][1])<.08));
  // Los puntos se filtran por categoría; la proximidad local es solo un filtro visual aproximado.
  const pointList=$('pointsList');pointList.replaceChildren();$('countPoints').textContent=String(visibleP.length);
  if(!visibleP.length)pointList.append(makeEl('p','empty','No hay puntos aprobados en esta selección.'));
  for(const p of visibleP){
    const marker=L.circleMarker([p.lat,p.lng],{radius:7,color:'#1f2937',weight:2,fillColor:'#facc15',fillOpacity:1}).addTo(pointLayers);
    const info=makeEl('div');info.append(makeEl('b','',p.title),makeEl('p','',p.description||CATEGORY_LABEL[p.category]||p.category));marker.bindPopup(info);
    const row=makeEl('button','point-item');row.type='button';row.append(makeEl('span','pin-symbol',''));
    const inner=makeEl('div');inner.append(makeEl('b','',p.title),makeEl('small','',CATEGORY_LABEL[p.category]||p.category));row.append(inner);
    row.addEventListener('click',()=>{showPoint(p);marker.openPopup();});pointList.append(row);
  }
  $('sheetSummary').textContent=`${visibleT.length} territorio${visibleT.length===1?'':'s'} · ${visibleP.length} punto${visibleP.length===1?'':'s'}`;
  applySelectionStyles();
}
map.on('click',()=>{if(!pickMode)clearSelection();});

async function loadData(){
  try{
    const response=await fetch('/api/data',{cache:'no-store'});
    if(!response.ok)throw Error('No se pudieron consultar los territorios.');
    const data=await response.json();
    const next=JSON.stringify([data.territories,data.points]);
    if(next===lastData)return; // Sin cambios: no cerrar popups ni redibujar.
    const first=!lastData;lastData=next;
    territories=Array.isArray(data.territories)?data.territories:[];points=Array.isArray(data.points)?data.points:[];
    render();showHint('Desplázate y acerca el mapa para explorar las calles');
    if(first)openFromHash();
  }catch(err){showHint('No se pudo actualizar el mapa; reintentando…');}
}
// Enlace directo: /#territorio-12 abre y resalta ese territorio.
function openFromHash(){
  const m=location.hash.match(/^#territorio-(\d+)$/);if(!m)return;
  const t=territories.find(x=>String(x.number)===m[1]);
  if(t){if($('locality').value!=='all'&&$('locality').value!==t.locality){$('locality').value='all';render();}selectTerritory(t.id);}
}
async function initialize(){
  try{const r=await fetch('/api/config');const cfg=await r.json();siteKey=cfg.turnstileSiteKey||'';}
  catch(_){siteKey='';}
  if(!siteKey){$('contributionHelp').textContent='Los aportes quedarán habilitados cuando se configure Turnstile en Cloudflare.';}
  await loadData();connectLive();
  setInterval(()=>{if(!document.hidden)loadData();},60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)loadData();});
}
function connectLive(){
  try{
    const socket=new WebSocket(`${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/api/live`);liveSocket=socket;
    socket.addEventListener('open',()=>{$('liveStatus').classList.add('online');$('liveStatus').lastChild.textContent=' En vivo';});
    socket.addEventListener('message',(evt)=>{try{if(JSON.parse(evt.data).type==='updated')loadData();}catch(_){}});
    socket.addEventListener('close',()=>{
      if(liveSocket!==socket)return;
      $('liveStatus').classList.remove('online');$('liveStatus').lastChild.textContent=' Reconectando';setTimeout(connectLive,4000);
    });
    socket.addEventListener('error',()=>{try{socket.close();}catch(_){}});
  }catch(_){setTimeout(connectLive,6000);}
}

// ---------- Tarjeta de impresión ----------
function printTerritory(){
  const t=territories.find(x=>x.id===selectedId);const layer=territoryMap.get(selectedId);
  if(!t||!layer)return;
  $('printNum').textContent=String(t.number);$('printNum').style.background=colorOf(t.locality);
  $('printTitle').textContent=`Territorio #${t.number}`;
  $('printMeta').textContent=`${t.locality} · Impreso el ${new Date().toLocaleDateString('es-PE',{day:'numeric',month:'long',year:'numeric'})}`;
  document.body.classList.add('print-mode');
  map.invalidateSize();map.fitBounds(layer.getBounds(),{padding:[30,30],maxZoom:18,animate:false});
  // Esperar a que carguen las imágenes del mapa (máximo 3 s).
  let done=false;const go=()=>{if(done)return;done=true;window.print();};
  const tiles=Object.values(map._layers).filter(l=>l instanceof L.TileLayer);
  let pending=tiles.filter(l=>l.isLoading&&l.isLoading()).length;
  if(!pending)setTimeout(go,350);
  tiles.forEach(l=>l.once('load',()=>{if(--pending<=0)setTimeout(go,250);}));
  setTimeout(go,3000);
}
window.addEventListener('afterprint',()=>{
  if(!document.body.classList.contains('print-mode'))return;
  document.body.classList.remove('print-mode');map.invalidateSize();
});
$('printSelected').addEventListener('click',printTerritory);

$('locality').addEventListener('change',()=>{const v=$('locality').value;if(v!=='all')map.setView(locations[v],14);render();closeMobile();});
$('categoryFilter').addEventListener('change',render);
$('locateBtn').addEventListener('click',()=>map.locate({setView:true,maxZoom:17,enableHighAccuracy:true}));
map.on('locationerror',()=>showHint('No se pudo obtener tu ubicación. Revisa el permiso del navegador.'));
map.on('locationfound',e=>{
  if(myLocation)map.removeLayer(myLocation);
  myLocation=L.circleMarker(e.latlng,{radius:8,color:'#fff',weight:3,fillColor:'#2563eb',fillOpacity:1}).addTo(map).bindPopup('Ubicación aproximada del dispositivo').openPopup();
});
$('searchBtn').addEventListener('click',searchPlace);
$('search').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();searchPlace();}});
async function searchPlace(){
  const q=$('search').value.trim();if(q.length<4){showHint('Escribe al menos 4 caracteres para buscar.');return;}
  $('searchBtn').disabled=true;$('searchResults').hidden=false;
  $('searchResults').replaceChildren(makeEl('p','empty','Buscando ubicación…'));
  try{
    const r=await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);const data=await r.json();
    if(!r.ok)throw Error(data.error||'No hay resultados.');
    $('searchResults').replaceChildren();
    if(!data.length)$('searchResults').append(makeEl('p','empty','No se encontraron ubicaciones.'));
    data.forEach(x=>{const b=makeEl('button','',x.label);b.type='button';b.addEventListener('click',()=>{map.setView([x.lat,x.lng],17);$('searchResults').hidden=true;closeMobile();});$('searchResults').append(b);});
  }catch(e){$('searchResults').replaceChildren(makeEl('p','empty',e.message));}
  finally{$('searchBtn').disabled=false;}
}
$('addPointBtn').addEventListener('click',()=>{
  if(!siteKey){showHint('Para sugerir puntos, el administrador debe configurar Turnstile.');return;}
  pickMode=true;map.getContainer().style.cursor='crosshair';showHint('Toca la ubicación exacta en el mapa para sugerir un punto');closeMobile();
});
map.on('click',e=>{
  if(!pickMode)return;pickMode=false;map.getContainer().style.cursor='';selectedLatLng=e.latlng;
  if(tempMarker)map.removeLayer(tempMarker);
  tempMarker=L.marker(e.latlng,{draggable:true}).addTo(map);
  tempMarker.on('dragend',()=>{selectedLatLng=tempMarker.getLatLng();$('coordBox').textContent='Coordenadas: '+coordStr(selectedLatLng);});
  $('coordBox').textContent='Coordenadas: '+coordStr(e.latlng);
  $('pointModal').hidden=false;showHint('Ubicación seleccionada · punto pendiente de aprobación');
  ensureTurnstile();
});
function ensureTurnstile(){
  if(!siteKey)return;
  if(window.turnstile){if(tokenWidget===null)tokenWidget=window.turnstile.render('#turnstileMount',{sitekey:siteKey});return;}
  if(document.querySelector('script[data-turnstile]'))return;
  const s=document.createElement('script');s.dataset.turnstile='1';s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';s.async=true;
  s.onload=()=>{if(window.turnstile&&tokenWidget===null)tokenWidget=window.turnstile.render('#turnstileMount',{sitekey:siteKey});};
  document.head.append(s);
}
function closeModal(){
  $('pointModal').hidden=true;$('proposalStatus').textContent='';if(tempMarker){map.removeLayer(tempMarker);tempMarker=null;}selectedLatLng=null;
  if(window.turnstile&&tokenWidget!==null)window.turnstile.reset(tokenWidget);
}
$('closeShade').addEventListener('click',closeModal);$('closeModal').addEventListener('click',closeModal);$('cancelModal').addEventListener('click',closeModal);
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape')return;
  if(!$('pointModal').hidden)closeModal();else if(selectedId)clearSelection();
});
$('proposalForm').addEventListener('submit',async e=>{
  e.preventDefault();if(!selectedLatLng)return;
  const token=window.turnstile&&tokenWidget!==null?window.turnstile.getResponse(tokenWidget):'';
  if(!token){$('proposalStatus').textContent='Completa la verificación anti-bots.';return;}
  const payload={lat:selectedLatLng.lat,lng:selectedLatLng.lng,title:$('pointTitle').value.trim(),category:$('pointCategory').value,description:$('pointDescription').value.trim(),turnstileToken:token};
  $('submitPoint').disabled=true;$('proposalStatus').textContent='Enviando sugerencia…';
  try{
    const r=await fetch('/api/proposals',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
    const data=await r.json();if(!r.ok)throw Error(data.error||'No se pudo enviar.');
    $('proposalStatus').textContent='¡Gracias! El punto se envió para revisión y todavía no es público.';
    $('proposalForm').reset();setTimeout(closeModal,1600);
  }catch(err){$('proposalStatus').textContent=err.message;if(window.turnstile&&tokenWidget!==null)window.turnstile.reset(tokenWidget);}
  finally{$('submitPoint').disabled=false;}
});
initialize();
})();
