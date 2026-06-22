import { initializeApp }   from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getFirestore, collection, addDoc, getDocs,
  updateDoc, deleteDoc, doc, setDoc, onSnapshot, Timestamp, query, where
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// ── Firebase config (gimbo-adb82 — same project as gym) ──────────────────────
const firebaseConfig = {
  apiKey:            "AIzaSyCLSv_PjFV0Fygq3eQ7cH6tZoAyvdvHloA",
  authDomain:        "gimbo-adb82.firebaseapp.com",
  projectId:         "gimbo-adb82",
  storageBucket:     "gimbo-adb82.firebasestorage.app",
  messagingSenderId: "278449413041",
  appId:             "1:278449413041:web:e275e41cb2f87d0dc6fb90",
  measurementId:     "G-1DZ1TH1GTY"
};

// Named instance avoids "app already exists" crash if other Firebase
// files (gym members, attendance etc.) are loaded in the same session
const app = initializeApp(firebaseConfig, 'zumba-members');
const db  = getFirestore(app);

let allMembers = [];
let editingId  = null;

// ── Helpers ───────────────────────────────────────────────────
// Zumba uses Z-prefixed IDs: Z001, Z002, Z003 …
const ZUMBA_PREFIX = 'Z';

function padPowerId(n) {
  // If already has Z prefix (e.g. editing existing member), preserve it
  const s = String(n).trim();
  const match = s.match(/^([A-Za-z]*)(\d+)$/);
  if (match) return match[1] + String(parseInt(match[2])).padStart(3, '0');
  return ZUMBA_PREFIX + String(parseInt(n) || 1).padStart(3, '0');
}

function generatePowerId(members) {
  // Extract numeric part from Z001, Z002 etc and find next gap
  const ids = members
    .map(m => { const match = String(m.powerId||'').match(/^[A-Za-z]*(\d+)$/); return match ? parseInt(match[1]) : NaN; })
    .filter(n => !isNaN(n))
    .sort((a, b) => a - b);
  let expected = 1;
  for (let id of ids) { if (id !== expected) break; expected++; }
  return ZUMBA_PREFIX + String(expected).padStart(3, '0');
}

const PACKAGE_DAYS   = { '1 month':30,'3 months':90,'6 months':180,'1 year':365,'5 years':1825 };
const PACKAGE_MONTHS = { '1 month':1,'3 months':3,'6 months':6,'1 year':12,'5 years':60 };

function getPackageDays(pkg) { return pkg ? (PACKAGE_DAYS[pkg.toLowerCase()]||null) : null; }

function addMonthsToDate(dateStr, months) {
  if (!dateStr||!months) return '';
  const d = new Date(dateStr+'T00:00:00');
  d.setMonth(d.getMonth()+months);
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}

function todayString() {
  const d = new Date();
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}

function buildFeeDoc(memberId, powerId, name, amount, joinDateStr, pkg) {
  return {
    memberId, powerId, name, amount,
    month:       joinDateStr.substring(0,7),
    status:      'paid',
    date:        joinDateStr,
    package:     pkg,
    paymentDate: joinDateStr,
    nextPayment: addMonthsToDate(joinDateStr, PACKAGE_MONTHS[(pkg||'').toLowerCase()]||1)
  };
}

async function checkExpiredPausedMembers(members) {
  const now = Date.now();
  const expired = members.filter(m => {
    if (m.status !== 'paused' || !m.pausedDate) return false;
    const days = getPackageDays(m.package);
    if (!days) return false;
    const pausedMs = m.pausedDate.seconds ? m.pausedDate.seconds*1000
      : (typeof m.pausedDate.toDate==='function' ? m.pausedDate.toDate().getTime() : null);
    return pausedMs && ((now-pausedMs)/86400000) > days;
  });
  for (const m of expired) {
    try {
      await updateDoc(doc(db,'zumba_members',m.id),{status:'left'});
      showToast(`${m.name||'Member'} marked as Left (package expired while paused)`,'error');
    } catch(err) { console.error('Auto-expire error',m.id,err); }
  }
}

// ── Realtime listener ─────────────────────────────────────────
const membersCol = collection(db,'zumba_members');

// Safety timeout — if onSnapshot doesn't fire in 10s, show an error
const _loadTimeout = setTimeout(() => {
  const tbody = document.getElementById('membersTableBody');
  if (tbody && tbody.innerHTML.includes('Loading members')) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:32px;color:var(--danger);">
      ⚠️ Could not connect to database. Check your internet connection and Firebase config.
    </td></tr>`;
    showToast('Firebase connection failed — check console (F12)','error');
  }
}, 10000);

onSnapshot(membersCol, snap => {
  clearTimeout(_loadTimeout);
  allMembers = snap.docs.map(d => ({id:d.id,...d.data()}));
  checkExpiredPausedMembers(allMembers);
  renderMembers();
}, err => {
  clearTimeout(_loadTimeout);
  console.error('Snapshot error:',err);
  const tbody = document.getElementById('membersTableBody');
  if (tbody) tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:32px;color:var(--danger);">
    ⚠️ Firebase error: ${err.code || err.message}
  </td></tr>`;
  showToast('Firebase error: '+err.message,'error');
});

// ── Render table ──────────────────────────────────────────────
function renderMembers() {
  const search = (document.getElementById('memberSearch').value||'').toLowerCase();
  const filter = document.getElementById('memberStatusFilter').value;
  const tbody  = document.getElementById('membersTableBody');

  let list = [...allMembers].sort((a,b) => {
    const na = parseInt((a.powerId||'').replace(/\D/g,'')) || 0;
    const nb = parseInt((b.powerId||'').replace(/\D/g,'')) || 0;
    return na - nb;
  });
  if (filter !== 'all') list = list.filter(m => m.status === filter);
  if (search) list = list.filter(m =>
    (m.name||'').toLowerCase().includes(search) ||
    (m.powerId||'').toLowerCase().includes(search) ||
    (m.phone||'').toLowerCase().includes(search) ||
    (m.email||'').toLowerCase().includes(search)
  );

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty-state"><p class="empty-state-text">No members found.</p></td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(m => {
    const badgeClass = m.status==='active' ? 'badge-active' : m.status==='paused' ? 'badge-paused' : 'badge-left';
    let actionBtns = '';
    if (m.status==='active') {
      actionBtns = `
        <button class="btn btn-sm btn-secondary" onclick="window._editMember('${m.id}')">Edit</button>
        <button class="btn btn-sm btn-warning"   onclick="window._pauseMember('${m.id}')">Pause</button>
        <button class="btn btn-sm btn-danger"    onclick="window._deleteMember('${m.id}')">Delete</button>`;
    } else if (m.status==='paused') {
      actionBtns = `
        <button class="btn btn-sm btn-secondary" onclick="window._editMember('${m.id}')">Edit</button>
        <button class="btn btn-sm btn-success"   onclick="window._activateMember('${m.id}')">Activate</button>
        <button class="btn btn-sm btn-danger"    onclick="window._deleteMember('${m.id}')">Delete</button>`;
    } else {
      actionBtns = `
        <button class="btn btn-sm btn-success" onclick="window._openRejoinModal('${m.id}','${(m.name||'').replace(/'/g,"\\'")}')">Rejoin</button>
        <button class="btn btn-sm btn-danger"  onclick="window._deleteMember('${m.id}')">Delete</button>`;
    }
    const displayDate = m.joinDate ? formatDate(m.joinDate) : formatDate(m.joinedDate);

    // Face registered badge — based on hasFace field, no faceId
    const faceBadge = m.hasFace
      ? `<span style="background:rgba(0,255,136,0.12);color:#00d970;border:1px solid rgba(0,255,136,0.3);border-radius:6px;padding:2px 8px;font-size:0.75rem;font-weight:700;">✓ Registered</span>`
      : `<span style="font-size:0.7rem;color:var(--text-secondary);">—</span>`;

    return `
      <tr>
        <td><strong>${m.powerId||'-'}</strong></td>
        <td>${m.name||'-'}</td>
        <td>${m.phone||'-'}</td>
        <td>${m.package||'-'}</td>
        <td>${m.fitnessGoal||'-'}</td>
        <td><span class="badge ${badgeClass}">${(m.status||'unknown').toUpperCase()}</span></td>
        <td>${displayDate}</td>
        <td style="text-align:center;">${faceBadge}</td>
        <td><div class="btn-group">${actionBtns}</div></td>
      </tr>`;
  }).join('');
}

// ── Smart Time Recommendation ─────────────────────────────────
let _cachedSlots=[], _cachedAttendance=[], _cachedChunkMins=120;

function timeStrToMinutes(t) {
  if (!t) return null;
  const [h,m] = t.split(':').map(Number);
  return isNaN(h) ? null : h*60+(m||0);
}
function minsToLabel(m) {
  const h=Math.floor(m/60)%24, min=m%60, ampm=h<12?'AM':'PM', h12=h%12===0?12:h%12;
  return `${h12}:${String(min).padStart(2,'0')} ${ampm}`;
}
function generateSlots(timings, chunkMins) {
  const slots = [];
  if (!timings||!chunkMins) return slots;
  for (const [open,close] of [[timings.morningOpen,timings.morningClose],[timings.eveningOpen,timings.eveningClose]]) {
    const s=timeStrToMinutes(open), e=timeStrToMinutes(close);
    if (s==null||e==null||e<=s) continue;
    for (let x=s; x<e; x+=chunkMins)
      slots.push({label:`${minsToLabel(x)} – ${minsToLabel(Math.min(x+chunkMins,e))}`,startMin:x,endMin:Math.min(x+chunkMins,e)});
  }
  return slots;
}
function extractMinsFromDoc(data) {
  const t = data.checkIn||data.time||null;
  if (t && typeof t==='string') return timeStrToMinutes(t.substring(0,5));
  if (t && t.toDate) { const dt=t.toDate(); return dt.getHours()*60+dt.getMinutes(); }
  if (data.timestamp) {
    const dt = data.timestamp.toDate ? data.timestamp.toDate() : new Date(data.timestamp);
    if (!isNaN(dt)) return dt.getHours()*60+dt.getMinutes();
  }
  return null;
}
function getBestSlot() {
  if (!_cachedSlots.length) return null;
  const total = _cachedAttendance.length;
  if (total < 10) return null;
  const scored = _cachedSlots.map(s => ({...s,count:0}));
  for (const m of _cachedAttendance)
    for (const slot of scored)
      if (m>=slot.startMin && m<slot.endMin) { slot.count++; break; }
  const thr = Math.max(5, total*0.02);
  for (const s of scored) { s.load_ratio=s.count/total; s.score=s.load_ratio+(s.count<thr?0.05:0); }
  let c = scored.filter(s=>s.count>=thr);
  if (!c.length) c = scored;
  c.sort((a,b)=>a.score-b.score);
  return c[0]||null;
}
function updateSmartTimeUI(slot) {
  const el = document.getElementById('smartTimeText'); if (!el) return;
  if (!slot) { el.textContent='Flexible Timing ✨'; return; }
  const tag = slot.load_ratio<0.20?'Low Crowd 🟢':slot.load_ratio<0.40?'Medium Crowd 🟡':'High Crowd 🔴';
  el.textContent = `${slot.label} · ${tag}`;
}
function recalcAndDisplay() {
  if (!document.getElementById('memberModal')?.classList.contains('active')) return;
  updateSmartTimeUI(getBestSlot());
}
function loadSmartRecommendation() {
  const el=document.getElementById('smartTimeText'); if(el) el.textContent='Calculating…';
  recalcAndDisplay();
}

// ── gym_settings listener (uses zumba_settings if exists, falls back to gym_settings)
onSnapshot(doc(db,'zumba_settings','config'), snap => {
  if (!snap.exists()) return;
  const data=snap.data(), gt=data.gymTiming||{};
  const timings={morningOpen:gt.morningOpen||null,morningClose:gt.morningClose||null,eveningOpen:gt.eveningOpen||null,eveningClose:gt.eveningClose||null};
  _cachedChunkMins=Math.round((parseFloat(data.avg_time_spent_on_gym_by_member)||1)*60);
  _cachedSlots=generateSlots(timings,_cachedChunkMins);
  recalcAndDisplay();
},()=>{_cachedSlots=[];recalcAndDisplay();});

onSnapshot(collection(db,'zumba_attendance'), snap => {
  _cachedAttendance=[];
  snap.forEach(d=>{const m=extractMinsFromDoc(d.data());if(m!=null)_cachedAttendance.push(m);});
  recalcAndDisplay();
},()=>{_cachedAttendance=[];recalcAndDisplay();});

// ═════════════════════════════════════════════════════════════
//  FACE DETECTION — face-api.js
//
//  STORAGE (Zumba project):
//  ┌────────────────────────────────────────────────────────┐
//  │  zumba_members/{docId}                                 │
//  │    powerId, name, phone … hasFace: true/false          │
//  │    (NO descriptor here)                                │
//  ├────────────────────────────────────────────────────────┤
//  │  zumba_face_data/{powerId}                             │
//  │    powerId, name                                       │
//  │    faceDescriptor: [128 floats]                        │
//  │    faceRegisteredAt, memberDocId                       │
//  └────────────────────────────────────────────────────────┘
//  powerId is the ONLY identity key — no faceId anywhere.
// ═════════════════════════════════════════════════════════════

const FACE_MODELS_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model';
let faceModelsLoaded   = false;
let faceStream         = null;
let faceDetectTimer    = null;
let capturedDescriptor = null;  // Float32Array — 128 numbers

function setFaceStatus(msg, type='') {
  const el = document.getElementById('faceStatus');
  if (!el) return;
  el.textContent = msg;
  el.className   = 'face-status '+(type||'');
}

async function loadFaceModels() {
  if (faceModelsLoaded) return;
  setFaceStatus('Loading face AI models…','info');
  await faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODELS_URL);
  await faceapi.nets.faceLandmark68TinyNet.loadFromUri(FACE_MODELS_URL);
  await faceapi.nets.faceRecognitionNet.loadFromUri(FACE_MODELS_URL);
  faceModelsLoaded = true;
}

window.startFaceCapture = async function() {
  const btn = document.getElementById('faceStartBtn');
  btn.disabled = true; btn.textContent = 'Starting…';
  try {
    await loadFaceModels();
    faceStream = await navigator.mediaDevices.getUserMedia({video:{width:320,height:240,facingMode:'user'}});
    const video = document.getElementById('faceVideo');
    video.srcObject = faceStream;
    await video.play();
    document.getElementById('faceVideoWrap').classList.add('visible');
    document.getElementById('faceCapturePreview').classList.remove('visible');
    document.getElementById('faceSnapBtn').style.display = 'inline-flex';
    btn.style.display = 'none';
    document.getElementById('faceRetakeBtn').style.display = 'none';
    document.getElementById('faceDot').classList.add('active');
    setFaceStatus('Camera active — position your face in the frame.','warn');

    video.addEventListener('loadedmetadata', () => {
      const c = document.getElementById('faceCanvas');
      c.width = video.videoWidth; c.height = video.videoHeight;
    }, {once:true});

    startLiveDetection();
  } catch(err) {
    console.error('Camera error:',err);
    setFaceStatus('Camera access denied or unavailable.','error');
    btn.disabled = false; btn.textContent = '📷 Start Camera';
  }
};

function startLiveDetection() {
  const video  = document.getElementById('faceVideo');
  const canvas = document.getElementById('faceCanvas');
  const ctx    = canvas.getContext('2d');
  faceDetectTimer = setInterval(async () => {
    if (!video.videoWidth) return;
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    const det = await faceapi
      .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({inputSize:224,scoreThreshold:0.5}))
      .withFaceLandmarks(true);
    ctx.clearRect(0,0,canvas.width,canvas.height);
    if (det) {
      const b = det.detection.box;
      ctx.strokeStyle = '#22c55e'; ctx.lineWidth = 2;
      ctx.strokeRect(b.x,b.y,b.width,b.height);
      setFaceStatus('✓ Face detected — click "Capture Face".','ok');
      document.getElementById('faceSnapBtn').disabled = false;
    } else {
      setFaceStatus('No face detected — adjust position or lighting.','warn');
      document.getElementById('faceSnapBtn').disabled = true;
    }
  }, 350);
}

window.snapFace = async function() {
  const video   = document.getElementById('faceVideo');
  const snapBtn = document.getElementById('faceSnapBtn');
  snapBtn.disabled = true; snapBtn.textContent = 'Processing…';
  try {
    const det = await faceapi
      .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({inputSize:224,scoreThreshold:0.5}))
      .withFaceLandmarks(true)
      .withFaceDescriptor();
    if (!det) {
      setFaceStatus('No face detected. Try again.','error');
      snapBtn.disabled = false; snapBtn.textContent = '✓ Capture Face';
      return;
    }
    capturedDescriptor = det.descriptor;  // Float32Array 128

    const snap = document.createElement('canvas');
    snap.width = video.videoWidth; snap.height = video.videoHeight;
    snap.getContext('2d').drawImage(video,0,0);
    document.getElementById('faceCapturedImg').src = snap.toDataURL('image/jpeg',0.6);

    document.getElementById('faceCapturePreview').classList.add('visible');
    document.getElementById('faceVideoWrap').classList.remove('visible');
    document.getElementById('faceSnapBtn').style.display = 'none';
    document.getElementById('faceRetakeBtn').style.display = 'inline-flex';
    document.getElementById('faceDot').classList.remove('active');
    document.getElementById('faceDot').classList.add('captured');
    setFaceStatus('✓ Face captured! Ready to save.','ok');
    stopFaceCamera();
  } catch(err) {
    console.error('Snap error:',err);
    setFaceStatus('Error during capture. Try again.','error');
    snapBtn.disabled = false; snapBtn.textContent = '✓ Capture Face';
  }
};

window.retakeFace = function() {
  capturedDescriptor = null;
  document.getElementById('faceCapturePreview').classList.remove('visible');
  document.getElementById('faceDot').classList.remove('captured');
  const sb = document.getElementById('faceStartBtn');
  sb.style.display = 'inline-flex'; sb.disabled = false; sb.textContent = '📷 Start Camera';
  document.getElementById('faceSnapBtn').style.display = 'none';
  document.getElementById('faceRetakeBtn').style.display = 'none';
  setFaceStatus('Click "Start Camera" to register face.','');
};

function stopFaceCamera() {
  if (faceDetectTimer) { clearInterval(faceDetectTimer); faceDetectTimer = null; }
  if (faceStream)      { faceStream.getTracks().forEach(t => t.stop()); faceStream = null; }
  const v = document.getElementById('faceVideo');
  if (v) v.srcObject = null;
  document.getElementById('faceVideoWrap')?.classList.remove('visible');
}

function resetFaceUI() {
  stopFaceCamera();
  capturedDescriptor = null;
  document.getElementById('faceCapturePreview')?.classList.remove('visible');
  document.getElementById('faceVideoWrap')?.classList.remove('visible');
  document.getElementById('faceDot')?.classList.remove('active','captured');
  const sb = document.getElementById('faceStartBtn');
  if (sb) { sb.style.display='inline-flex'; sb.disabled=false; sb.textContent='📷 Start Camera'; }
  const snap = document.getElementById('faceSnapBtn');
  if (snap) { snap.style.display='none'; snap.disabled=false; snap.textContent='✓ Capture Face'; }
  const ret = document.getElementById('faceRetakeBtn');
  if (ret)  { ret.style.display='none'; }
  setFaceStatus('Click "Start Camera" to register face.','');
}

// ── Member modal ──────────────────────────────────────────────
window.openMemberModal = function(id=null) {
  editingId = id;
  document.getElementById('memberModalTitle').textContent = id ? 'Edit Member' : 'Add New Member';
  document.getElementById('memberForm').reset();
  document.getElementById('memberId').value = id||'';

  const faceSection = document.getElementById('faceCaptureSection');
  if (faceSection) faceSection.style.display = id ? 'none' : 'block';
  resetFaceUI();

  if (id) {
    const m = allMembers.find(x => x.id===id);
    if (m) {
      document.getElementById('memberPowerId').value     = m.powerId     ||'';
      document.getElementById('memberName').value        = m.name        ||'';
      document.getElementById('memberPhone').value       = m.phone       ||'';
      document.getElementById('memberEmail').value       = m.email       ||'';
      document.getElementById('memberPackage').value     = m.package     ||'1 Month';
      document.getElementById('memberFitnessGoal').value = 'Zumba';
      document.getElementById('memberStatus').value      = m.status      ||'active';
      document.getElementById('memberFee').value         = m.fee!=null    ? m.fee : 1000;
      const jd = m.joinDate||'';
      document.getElementById('memberJoinDate').value    = jd;
      const months = PACKAGE_MONTHS[(m.package||'1 Month').toLowerCase()]||1;
      document.getElementById('memberNextPayment').value = jd ? addMonthsToDate(jd,months) : '';
    }
  } else {
    document.getElementById('memberPowerId').value     = generatePowerId(allMembers);
    document.getElementById('memberFee').value         = 1000;
    document.getElementById('memberFitnessGoal').value = 'Zumba';
    const today = todayString();
    document.getElementById('memberJoinDate').value    = today;
    document.getElementById('memberNextPayment').value = addMonthsToDate(today,1);
  }

  openModal('memberModal');
  loadSmartRecommendation();
};

// ── Save member ───────────────────────────────────────────────
window.saveMember = async function(e) {
  e.preventDefault();
  const saveBtn = document.getElementById('memberSaveBtn');
  saveBtn.disabled = true; saveBtn.textContent = 'Saving...';

  const docId  = document.getElementById('memberId').value;
  let powerId  = document.getElementById('memberPowerId').value.trim();
  if (!docId) powerId = generatePowerId(allMembers);
  else        powerId = padPowerId(powerId);

  const name        = document.getElementById('memberName').value.trim();
  const phone       = document.getElementById('memberPhone').value.trim();
  const email       = document.getElementById('memberEmail').value.trim();
  const pkg         = document.getElementById('memberPackage').value;
  const fitnessGoal = document.getElementById('memberFitnessGoal').value;
  const status      = document.getElementById('memberStatus').value.toLowerCase();
  const fee         = parseFloat(document.getElementById('memberFee').value)||0;
  const joinDateStr = document.getElementById('memberJoinDate').value||todayString();
  const pkgLower    = pkg.toLowerCase();
  const membershipDays = PACKAGE_DAYS[pkgLower]||30;
  const joinTimestamp  = Timestamp.fromDate(new Date(joinDateStr+'T00:00:00'));

  try {
    if (docId) {
      // ── EDIT: never touch face data ──────────────────────────
      await updateDoc(doc(db,'zumba_members',docId),{
        powerId, name, phone, email,
        package: pkg, fitnessGoal, status, fee,
        membershipDays,
        joinDate:    joinDateStr,
        joinedDate:  joinTimestamp,
        lastPayment: joinTimestamp
      });
      const feesQ    = query(collection(db,'zumba_fees'),where('memberId','==',docId));
      const feesSnap = await getDocs(feesQ);
      const feeDoc   = buildFeeDoc(docId,powerId,name,fee,joinDateStr,pkg);
      if (!feesSnap.empty) await updateDoc(feesSnap.docs[0].ref,feeDoc);
      else                 await addDoc(collection(db,'zumba_fees'),feeDoc);
      showToast('Zumba Member updated successfully','success');

    } else {
      // ── ADD: write face if captured ──────────────────────────
      let faceDescriptor = null;
      if (capturedDescriptor) {
        faceDescriptor = Array.from(capturedDescriptor); // Float32Array → Array(128)
      }

      // Write zumba_members doc (NO descriptor stored here)
      const memberRef = await addDoc(collection(db,'zumba_members'),{
        powerId, name, phone, email,
        package: pkg, fitnessGoal, status, fee,
        membershipDays,
        joinDate:    joinDateStr,
        joinedDate:  joinTimestamp,
        lastPayment: joinTimestamp,
        hasFace:     !!faceDescriptor   // true/false — for the table badge only
      });

      // Write zumba_face_data (scanner reads ONLY this)
      if (faceDescriptor) {
        await setDoc(doc(db,'zumba_face_data',powerId),{
          powerId,
          name,
          faceDescriptor,               // Array(128) — lives here only
          faceRegisteredAt: new Date().toISOString(),
          memberDocId: memberRef.id
        });
        console.log(`[ZumbaMembers] zumba_face_data/${powerId} written ✓`);
      } else {
        // Create placeholder so collection doc exists for this member
        await setDoc(doc(db,'zumba_face_data',powerId),{
          powerId,
          name,
          faceDescriptor:   null,
          faceRegisteredAt: null,
          memberDocId:      memberRef.id,
          source:           'placeholder_no_face_registered'
        });
      }

      await addDoc(collection(db,'zumba_fees'), buildFeeDoc(memberRef.id,powerId,name,fee,joinDateStr,pkg));
      showToast(
        faceDescriptor
          ? `Zumba Member added ✓  |  Face registered for Power ID: ${powerId}`
          : 'Zumba Member added (no face registered — register later)',
        'success'
      );
    }
    closeModal('memberModal');
  } catch(err) {
    console.error('Save member error:',err);
    showToast('Error saving member: '+err.message,'error');
  } finally {
    saveBtn.disabled = false; saveBtn.textContent = 'Save Member';
  }
};

// ── Member actions ────────────────────────────────────────────
window._editMember    = id => window.openMemberModal(id);
window.editMember     = window._editMember;

window._pauseMember   = async function(id) {
  try { await updateDoc(doc(db,'zumba_members',id),{status:'paused',pausedDate:Timestamp.now()}); showToast('Member paused','success'); }
  catch(err) { showToast('Error: '+err.message,'error'); }
};
window.pauseMember = window._pauseMember;

window._activateMember = async function(id) {
  try { await updateDoc(doc(db,'zumba_members',id),{status:'active'}); showToast('Member activated','success'); }
  catch(err) { showToast('Error: '+err.message,'error'); }
};
window.activateMember = window._activateMember;

window._deleteMember = async function(id) {
  if (!confirm('Delete this Zumba member?')) return;
  try {
    const member = allMembers.find(m => m.id===id);
    await deleteDoc(doc(db,'zumba_members',id));
    // Remove face data too
    if (member?.powerId) {
      try {
        await deleteDoc(doc(db,'zumba_face_data',member.powerId));
        console.log(`[ZumbaMembers] zumba_face_data/${member.powerId} deleted ✓`);
      } catch(fErr) { console.warn('[ZumbaMembers] face_data delete skipped:',fErr.code); }
    }
    showToast('Zumba Member deleted','success');
  } catch(err) { showToast('Error: '+err.message,'error'); }
};
window.deleteMember = window._deleteMember;

window.filterMembers = function() { renderMembers(); };

window.openDeleteAllModal = function() {
  document.getElementById('confirmDeleteAllBtn').disabled = false;
  openModal('deleteAllModal');
};

window.deleteAllMembers = async function() {
  const btn = document.getElementById('confirmDeleteAllBtn');
  btn.disabled = true; btn.textContent = 'Deleting...';
  try {
    const snap = await getDocs(membersCol);
    await Promise.all(snap.docs.map(d => deleteDoc(doc(db,'zumba_members',d.id))));
    showToast('All Zumba members deleted','success');
    closeModal('deleteAllModal');
  } catch(err) {
    showToast('Error: '+err.message,'error');
  } finally { btn.disabled=false; btn.textContent='Yes, Delete All'; }
};

window._openRejoinModal = function(memberId,memberName) {
  document.getElementById('rejoinMemberId').value         = memberId;
  document.getElementById('rejoinMemberName').textContent = memberName;
  document.getElementById('rejoinDate').value             = new Date().toLocaleDateString('en-CA');
  openModal('rejoinModal');
};
window.openRejoinModal = function(memberId) {
  const m = allMembers.find(x => x.id===memberId);
  window._openRejoinModal(memberId, m ? m.name : 'Member');
};

window.confirmRejoin = async function() {
  const id   = document.getElementById('rejoinMemberId').value;
  const date = document.getElementById('rejoinDate').value;
  if (!date) { showToast('Please select a rejoin date','error'); return; }
  if (!id)   { showToast('Invalid member ID','error'); return; }
  try {
    const m      = allMembers.find(x => x.id===id);
    const pkg    = m?.package||'1 Month';
    const pid    = padPowerId(m?.powerId||'Z001');
    await updateDoc(doc(db,'zumba_members',id),{
      status:      'active',
      joinDate:    date,
      joinedDate:  Timestamp.fromDate(new Date(date+'T00:00:00')),
      lastPayment: Timestamp.fromDate(new Date(date+'T00:00:00'))
    });
    await addDoc(collection(db,'zumba_fees'), buildFeeDoc(id,pid,m?.name||'',m?.fee||0,date,pkg));
    showToast('Zumba Member rejoined successfully','success');
    closeModal('rejoinModal');
  } catch(err) { showToast('Error: '+err.message,'error'); }
};

// ── Date formatter ────────────────────────────────────────────
function formatDate(val) {
  if (!val) return '-';
  let d;
  if (val && typeof val.toDate==='function') d=val.toDate();
  else if (val && val.seconds) d=new Date(val.seconds*1000);
  else d=new Date(val);
  if (isNaN(d)) return '-';
  return d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});
}