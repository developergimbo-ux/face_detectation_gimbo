import { initializeApp }   from "https://www.gstatic.com/firebasejs/12.12.0/firebase-app.js";
import {
  getFirestore, collection, addDoc, getDocs,
  updateDoc, deleteDoc, doc, setDoc, onSnapshot, Timestamp, query, where
} from "https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js";

const firebaseConfig = {
    apiKey: "AIzaSyCLSv_PjFV0Fygq3eQ7cH6tZoAyvdvHloA",
    authDomain: "gimbo-adb82.firebaseapp.com",
    projectId: "gimbo-adb82",
    storageBucket: "gimbo-adb82.firebasestorage.app",
    messagingSenderId: "278449413041",
    appId: "1:278449413041:web:e275e41cb2f87d0dc6fb90",
    measurementId: "G-1DZ1TH1GTY",
};

const app       = initializeApp(firebaseConfig);
const db        = getFirestore(app);


// ── Modal helpers (fallback if not defined by index_main.js) ──
if (typeof openModal === 'undefined') {
  window.openModal = function(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('active');
  };
}
if (typeof closeModal === 'undefined') {
  window.closeModal = function(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('active');
  };
}

let allMembers = [];
let editingId  = null;

// ── $ shortcut ────────────────────────────────────────────────
const $ = id => document.getElementById(id);

// ── Power ID helpers ──────────────────────────────────────────
function padPowerId(n) {
  return String(parseInt(n) || 0).padStart(3, '0');
}
function generatePowerId(members) {
  const ids = members.map(m => parseInt(m.powerId)).filter(n => !isNaN(n)).sort((a,b) => a-b);
  let expected = 1;
  for (let id of ids) { if (id !== expected) break; expected++; }
  return padPowerId(expected);
}

// ── Package helpers ───────────────────────────────────────────
const PACKAGE_DAYS   = { '1 month':30, '3 months':90, '6 months':180, '1 year':365, '5 years':1825 };
const PACKAGE_MONTHS = { '1 month':1,  '3 months':3,  '6 months':6,   '1 year':12,  '5 years':60  };

function getPackageDays(pkg) { return pkg ? (PACKAGE_DAYS[pkg.toLowerCase()] || null) : null; }

function addMonthsToDate(dateStr, months) {
  if (!dateStr || !months) return '';
  const d = new Date(dateStr + 'T00:00:00');
  d.setMonth(d.getMonth() + months);
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}

function todayString() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}

function buildFeeDoc(memberId, powerId, name, amount, joinDateStr, pkg) {
  return {
    memberId, powerId, name, amount,
    month:       joinDateStr.substring(0, 7),
    status:      'paid',
    date:        joinDateStr,
    package:     pkg,
    paymentDate: joinDateStr,
    nextPayment: addMonthsToDate(joinDateStr, PACKAGE_MONTHS[(pkg||'').toLowerCase()] || 1)
  };
}

// ── Auto-expire paused members ────────────────────────────────
async function checkExpiredPausedMembers(members) {
  const now = Date.now();
  const expired = members.filter(m => {
    if (m.status !== 'paused' || !m.pausedDate) return false;
    const days = getPackageDays(m.package);
    if (!days) return false;
    const pausedMs = m.pausedDate.seconds ? m.pausedDate.seconds * 1000
      : (typeof m.pausedDate.toDate === 'function' ? m.pausedDate.toDate().getTime() : null);
    return pausedMs && ((now - pausedMs) / 86400000) > days;
  });
  for (const m of expired) {
    try {
      await updateDoc(doc(db, 'members', m.id), { status: 'left' });
      showToast(`${m.name || 'Member'} marked as Left (package expired while paused)`, 'error');
    } catch(err) { console.error('Auto-expire error', m.id, err); }
  }
}

// ── Firestore real-time listener ──────────────────────────────
const membersCol = collection(db, 'members');
onSnapshot(membersCol, snapshot => {
  allMembers = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
  checkExpiredPausedMembers(allMembers);
  renderMembers();
}, err => {
  console.error('Snapshot error:', err);
  showToast('Failed to load members: ' + err.message, 'error');
});

// ── Render table ──────────────────────────────────────────────
function renderMembers() {
  const search = ($('memberSearch').value || '').toLowerCase();
  const filter = $('memberStatusFilter').value;
  const tbody  = $('membersTableBody');

  let list = [...allMembers].sort((a,b) => parseInt(a.powerId||0) - parseInt(b.powerId||0));
  if (filter !== 'all') list = list.filter(m => m.status === filter);
  if (search) list = list.filter(m =>
    (m.name||'').toLowerCase().includes(search) ||
    (m.powerId||'').toLowerCase().includes(search) ||
    (m.phone||'').toLowerCase().includes(search)
  );

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty-state"><p class="empty-state-text">No members found.</p></td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(m => {
    const badgeClass = m.status === 'active' ? 'badge-active' : m.status === 'paused' ? 'badge-paused' : 'badge-left';

    let actionBtns = '';
    if (m.status === 'active') {
      actionBtns = `
        <button class="btn btn-sm btn-secondary" onclick="window._editMember('${m.id}')">Edit</button>
        <button class="btn btn-sm btn-warning"   onclick="window._pauseMember('${m.id}')">Pause</button>
        <button class="btn btn-sm btn-danger"    onclick="window._deleteMember('${m.id}')">Delete</button>`;
    } else if (m.status === 'paused') {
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

    // Face registered badge — shows ✓ pill if face registered, dash if not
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

// ════════════════════════════════════════════════════════════
//  SMART TIME RECOMMENDATION
// ════════════════════════════════════════════════════════════
let _cachedSlots      = [];
let _cachedAttendance = [];
let _cachedChunkMins  = 120;

function timeStrToMinutes(t) {
  if (!t) return null;
  const [h, m] = t.split(':').map(Number);
  if (isNaN(h)) return null;
  return h * 60 + (m || 0);
}
function minsToLabel(m) {
  const h = Math.floor(m/60)%24, min = m%60;
  const ampm = h<12?'AM':'PM', h12 = h%12===0?12:h%12;
  return `${h12}:${String(min).padStart(2,'0')} ${ampm}`;
}
function generateSlots(timings, chunkMins) {
  const slots = [];
  if (!timings || !chunkMins) return slots;
  for (const [open, close] of [[timings.morningOpen,timings.morningClose],[timings.eveningOpen,timings.eveningClose]]) {
    const s = timeStrToMinutes(open), e = timeStrToMinutes(close);
    if (s==null||e==null||e<=s) continue;
    for (let x=s; x<e; x+=chunkMins)
      slots.push({ label:`${minsToLabel(x)} – ${minsToLabel(Math.min(x+chunkMins,e))}`, startMin:x, endMin:Math.min(x+chunkMins,e) });
  }
  return slots;
}
function extractMinsFromDoc(data) {
  if (data.checkIn) {
    if (typeof data.checkIn==='string') return timeStrToMinutes(data.checkIn.substring(0,5));
    if (data.checkIn.toDate) { const dt=data.checkIn.toDate(); return dt.getHours()*60+dt.getMinutes(); }
  }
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
  const scored = _cachedSlots.map(s => ({ ...s, count:0 }));
  for (const m of _cachedAttendance)
    for (const slot of scored)
      if (m >= slot.startMin && m < slot.endMin) { slot.count++; break; }
  const thr = Math.max(5, total*0.02);
  for (const s of scored) { s.load_ratio=s.count/total; s.score=s.load_ratio+(s.count<thr?0.05:0); }
  let c = scored.filter(s=>s.count>=thr);
  if (!c.length) c = scored;
  c.sort((a,b)=>a.score-b.score);
  return c[0]||null;
}
function updateSmartTimeUI(slot) {
  const el = $('smartTimeText'); if (!el) return;
  if (!slot) { el.textContent='Flexible Timing ✨'; return; }
  const tag = slot.load_ratio<0.20?'Low Crowd 🟢':slot.load_ratio<0.40?'Medium Crowd 🟡':'High Crowd 🔴';
  el.textContent = `${slot.label} · ${tag}`;
}
function recalcAndDisplay() {
  if (!$('memberModal')?.classList.contains('active')) return;
  updateSmartTimeUI(getBestSlot());
}
function loadSmartRecommendation() {
  const el=$('smartTimeText'); if(el) el.textContent='Calculating…';
  recalcAndDisplay();
}
onSnapshot(doc(db,'gym_settings','config'), snap=>{
  const data=snap.exists()?snap.data():{}, gt=data.gymTiming||{};
  const timings={morningOpen:gt.morningOpen||null,morningClose:gt.morningClose||null,eveningOpen:gt.eveningOpen||null,eveningClose:gt.eveningClose||null};
  _cachedChunkMins=Math.round((parseFloat(data.avg_time_spent_on_gym_by_member)||2)*60);
  _cachedSlots=generateSlots(timings,_cachedChunkMins);
  recalcAndDisplay();
},()=>{_cachedSlots=[];recalcAndDisplay();});
onSnapshot(collection(db,'attendance'),snap=>{
  _cachedAttendance=[];
  snap.forEach(d=>{const m=extractMinsFromDoc(d.data());if(m!=null)_cachedAttendance.push(m);});
  recalcAndDisplay();
},()=>{_cachedAttendance=[];recalcAndDisplay();});


// ════════════════════════════════════════════════════════════
//  FACE DETECTION  — face-api.js
//
//  STORAGE DESIGN (Firestore only, no Firebase Storage):
//  ┌──────────────────────────────────────────────────────┐
//  │  members/{docId}                                     │
//  │    powerId, name, phone, email, package …            │
//  │    hasFace : true/false  ← badge only                │
//  │    (NO faceDescriptor here)                          │
//  ├──────────────────────────────────────────────────────┤
//  │  face_data/{powerId}                                 │
//  │    powerId, name                                     │
//  │    faceDescriptor : [128 floats] ← lives here only  │
//  │    faceRegisteredAt, memberDocId                     │
//  └──────────────────────────────────────────────────────┘
//
//  Attendance scanner reads ONLY face_data — never members.
//  members collection stays lean; faceDescriptor never stored there.
//  powerId is the ONLY identity key — no faceId (F001…) anywhere.
// ════════════════════════════════════════════════════════════

// ── face-api.js guard: load dynamically if not already present ──
if (typeof faceapi === 'undefined') {
  const script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/dist/face-api.js';
  script.async = false;
  document.head.appendChild(script);
  await new Promise(resolve => script.onload = resolve);
}

const MODELS_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model';

let faceModelsLoaded   = false;
let faceStream         = null;
let faceDetectTimer    = null;
let capturedDescriptor = null;   // Float32Array — 128 numbers

function setFaceStatus(msg, type='') {
  const el=$('faceStatus'); if(!el) return;
  el.textContent=msg; el.className='face-status '+type;
}

async function loadFaceModels() {
  if (faceModelsLoaded) return;
  setFaceStatus('Loading face AI models…','info');
  await faceapi.nets.tinyFaceDetector.loadFromUri(MODELS_URL);
  await faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODELS_URL);
  await faceapi.nets.faceRecognitionNet.loadFromUri(MODELS_URL);
  faceModelsLoaded = true;
}

window.startFaceCapture = async function() {
  const btn=$('faceStartBtn');
  btn.disabled=true; btn.textContent='Starting…';
  try {
    await loadFaceModels();
    faceStream = await navigator.mediaDevices.getUserMedia({ video:{width:320,height:240,facingMode:'user'} });
    const video=$('faceVideo');
    video.srcObject=faceStream;
    await video.play();

    $('faceVideoWrap').classList.add('visible');
    $('faceCapturePreview').classList.remove('visible');
    $('faceSnapBtn').style.display='inline-flex';
    btn.style.display='none';
    $('faceDot').classList.add('active');
    setFaceStatus('Camera active — position your face in the frame.','warn');

    video.addEventListener('loadedmetadata',()=>{
      $('faceCanvas').width=video.videoWidth;
      $('faceCanvas').height=video.videoHeight;
    },{once:true});

    startLiveDetection();
  } catch(err) {
    console.error('Camera error:',err);
    setFaceStatus('Camera access denied or unavailable.','error');
    btn.disabled=false; btn.textContent='📷 Start Camera';
  }
};

function startLiveDetection() {
  const video=$('faceVideo'), canvas=$('faceCanvas'), ctx=canvas.getContext('2d');
  faceDetectTimer = setInterval(async()=>{
    if (!video.videoWidth) return;
    canvas.width=video.videoWidth; canvas.height=video.videoHeight;
    const det = await faceapi
      .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({inputSize:224,scoreThreshold:0.5}))
      .withFaceLandmarks(true);
    ctx.clearRect(0,0,canvas.width,canvas.height);
    if (det) {
      const b=det.detection.box;
      ctx.strokeStyle='#22c55e'; ctx.lineWidth=2;
      ctx.strokeRect(b.x,b.y,b.width,b.height);
      setFaceStatus('✓ Face detected — click "Capture Face".','ok');
      $('faceSnapBtn').disabled=false;
    } else {
      setFaceStatus('No face detected — adjust position or lighting.','warn');
      $('faceSnapBtn').disabled=true;
    }
  },350);
}

window.snapFace = async function() {
  const video=$('faceVideo'), snapBtn=$('faceSnapBtn');
  snapBtn.disabled=true; snapBtn.textContent='Processing…';
  try {
    const det = await faceapi
      .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({inputSize:224,scoreThreshold:0.5}))
      .withFaceLandmarks(true)
      .withFaceDescriptor();
    if (!det) {
      setFaceStatus('No face detected. Try again.','error');
      snapBtn.disabled=false; snapBtn.textContent='✓ Capture Face';
      return;
    }
    capturedDescriptor = det.descriptor;  // Float32Array — 128 numbers

    // Show small preview (local canvas only — NOT uploaded anywhere)
    const snap=document.createElement('canvas');
    snap.width=video.videoWidth; snap.height=video.videoHeight;
    snap.getContext('2d').drawImage(video,0,0);
    $('faceCapturedImg').src=snap.toDataURL('image/jpeg',0.6);

    $('faceCapturePreview').classList.add('visible');
    $('faceVideoWrap').classList.remove('visible');
    $('faceSnapBtn').style.display='none';
    $('faceDot').classList.remove('active');
    $('faceDot').classList.add('captured');
    setFaceStatus('✓ Face captured! Ready to save.','ok');
    stopCamera();
  } catch(err) {
    console.error('Snap error:',err);
    setFaceStatus('Error during capture. Try again.','error');
    snapBtn.disabled=false; snapBtn.textContent='✓ Capture Face';
  }
};

window.retakeFace = function() {
  capturedDescriptor=null;
  $('faceCapturePreview').classList.remove('visible');
  $('faceDot').classList.remove('captured');
  $('faceStartBtn').style.display='inline-flex';
  $('faceStartBtn').disabled=false;
  $('faceStartBtn').textContent='📷 Start Camera';
  $('faceSnapBtn').style.display='none';
  setFaceStatus('Click "Start Camera" to register face.','');
};

function stopCamera() {
  if (faceDetectTimer) { clearInterval(faceDetectTimer); faceDetectTimer=null; }
  if (faceStream)      { faceStream.getTracks().forEach(t=>t.stop()); faceStream=null; }
  const v=$('faceVideo'); if(v) v.srcObject=null;
  $('faceVideoWrap')?.classList.remove('visible');
}

function resetFaceUI() {
  stopCamera();
  capturedDescriptor=null;
  $('faceCapturePreview')?.classList.remove('visible');
  $('faceVideoWrap')?.classList.remove('visible');
  $('faceDot')?.classList.remove('active','captured');
  $('faceStartBtn').style.display='inline-flex';
  $('faceStartBtn').disabled=false;
  $('faceStartBtn').textContent='📷 Start Camera';
  $('faceSnapBtn').style.display='none';
  $('faceSnapBtn').disabled=false;
  $('faceSnapBtn').textContent='✓ Capture Face';
  setFaceStatus('Click "Start Camera" to register face.','');
}


// ════════════════════════════════════════════════════════════
//  MEMBER MODAL
// ════════════════════════════════════════════════════════════

window.openMemberModal = function(id=null) {
  editingId=id;
  $('memberModalTitle').textContent = id ? 'Edit Member' : 'Add New Member';
  $('memberForm').reset();
  $('memberId').value=id||'';

  // Face section: visible only in ADD mode
  const faceSection=$('faceCaptureSection');
  if (faceSection) faceSection.style.display = id ? 'none' : 'block';
  resetFaceUI();

  if (id) {
    const m=allMembers.find(x=>x.id===id);
    if (m) {
      $('memberPowerId').value     = m.powerId     ||'';
      $('memberName').value        = m.name        ||'';
      $('memberPhone').value       = m.phone       ||'';
      $('memberEmail').value       = m.email       ||'';
      $('memberPackage').value     = m.package     ||'1 Month';
      $('memberFitnessGoal').value = m.fitnessGoal ||'Cardio';
      $('memberStatus').value      = m.status      ||'active';
      $('memberFee').value         = m.fee!=null    ? m.fee : 1000;
      const jd=m.joinDate||'';
      $('memberJoinDate').value    = jd;
      $('memberNextPayment').value = jd ? addMonthsToDate(jd, PACKAGE_MONTHS[(m.package||'1 Month').toLowerCase()]||1) : '';
    }
  } else {
    $('memberPowerId').value     = generatePowerId(allMembers);
    $('memberFee').value         = 1000;
    const today                  = todayString();
    $('memberJoinDate').value    = today;
    $('memberNextPayment').value = addMonthsToDate(today,1);
  }

  openModal('memberModal');
  loadSmartRecommendation();
};

// ── Save member ───────────────────────────────────────────────
window.saveMember = async function(e) {
  e.preventDefault();
  const saveBtn=$('memberSaveBtn');
  saveBtn.disabled=true; saveBtn.textContent='Saving...';

  const docId   = $('memberId').value;
  let powerId   = $('memberPowerId').value.trim();
  if (!docId) powerId=generatePowerId(allMembers);
  else        powerId=padPowerId(powerId);

  const name        = $('memberName').value.trim();
  const phone       = $('memberPhone').value.trim();
  const email       = $('memberEmail').value.trim();
  const pkg         = $('memberPackage').value;
  const fitnessGoal = $('memberFitnessGoal').value;
  const status      = $('memberStatus').value.toLowerCase();
  const fee         = parseFloat($('memberFee').value)||0;
  const joinDateStr = $('memberJoinDate').value||todayString();
  const pkgLower    = pkg.toLowerCase();
  const membershipDays = PACKAGE_DAYS[pkgLower]||30;
  const months         = PACKAGE_MONTHS[pkgLower]||1;
  const joinTimestamp  = Timestamp.fromDate(new Date(joinDateStr+'T00:00:00'));

  try {
    if (docId) {
      // ── EDIT: never modify face data ──────────────────────
      await updateDoc(doc(db,'members',docId),{
        powerId,name,phone,email,
        package:pkg,fitnessGoal,status,fee,
        membershipDays,
        joinDate:    joinDateStr,
        joinedDate:  joinTimestamp,
        lastPayment: joinTimestamp
      });
      const feesQ    = query(collection(db,'fees'),where('memberId','==',docId));
      const feesSnap = await getDocs(feesQ);
      const feeDoc   = buildFeeDoc(docId,powerId,name,fee,joinDateStr,pkg);
      if (!feesSnap.empty) await updateDoc(feesSnap.docs[0].ref,feeDoc);
      else                 await addDoc(collection(db,'fees'),feeDoc);
      showToast('Member updated successfully','success');

    } else {
      // ── ADD new member ────────────────────────────────────
      let faceDescriptor = null;

      if (capturedDescriptor) {
        faceDescriptor = Array.from(capturedDescriptor); // Float32Array → Array(128)
      }

      // ── Write to members (profile data only — NO faceId, NO descriptor) ──
      const memberRef = await addDoc(collection(db,'members'), {
        powerId, name, phone, email,
        package: pkg, fitnessGoal, status, fee,
        membershipDays,
        joinDate:    joinDateStr,
        joinedDate:  joinTimestamp,
        lastPayment: joinTimestamp,
        hasFace:     !!faceDescriptor      // true/false — for the table badge only
      });

      // ── Write to face_data (recognition-only, scanner reads ONLY this) ──
      if (faceDescriptor) {
        await setDoc(doc(db, 'face_data', powerId), {
          powerId,
          name,
          faceDescriptor,               // Array(128) — lives here only, never in members
          faceRegisteredAt: new Date().toISOString(),
          memberDocId: memberRef.id     // back-reference for admin lookups
        });
        console.log(`[Members] face_data/${powerId} written ✓`);
      }

      await addDoc(collection(db,'fees'), buildFeeDoc(memberRef.id, powerId, name, fee, joinDateStr, pkg));

      showToast(
        faceDescriptor
          ? `Member added ✓  |  Face registered for Power ID: ${powerId}`
          : 'Member added (no face registered)',
        'success'
      );
    }

    closeModal('memberModal');
  } catch(err) {
    console.error('Save member error:',err);
    showToast('Error saving member: '+err.message,'error');
  } finally {
    saveBtn.disabled=false; saveBtn.textContent='Save Member';
  }
};

// ── Other member actions ──────────────────────────────────────
window._editMember    = id => window.openMemberModal(id);
window.editMember     = window._editMember;

window._pauseMember = async function(id) {
  try { await updateDoc(doc(db,'members',id),{status:'paused',pausedDate:Timestamp.now()}); showToast('Member paused','success'); }
  catch(err) { showToast('Error: '+err.message,'error'); }
};
window.pauseMember = window._pauseMember;

window._activateMember = async function(id) {
  try { await updateDoc(doc(db,'members',id),{status:'active'}); showToast('Member activated','success'); }
  catch(err) { showToast('Error: '+err.message,'error'); }
};
window.activateMember = window._activateMember;

window._deleteMember = async function(id) {
  if (!confirm('Are you sure you want to delete this member?')) return;
  try {
    const member = allMembers.find(m => m.id === id);
    await deleteDoc(doc(db,'members',id));
    // ── Keep face_data in sync: remove the recognition record too ──
    if (member?.powerId) {
      try {
        await deleteDoc(doc(db, 'face_data', member.powerId));
        console.log(`[Members] face_data/${member.powerId} deleted ✓`);
      } catch(fErr) {
        // face_data doc may not exist (member had no face) — that's fine
        console.warn('[Members] face_data delete skipped (may not exist):', fErr.code);
      }
    }
    showToast('Member deleted','success');
  } catch(err) { showToast('Error: '+err.message,'error'); }
};
window.deleteMember = window._deleteMember;

window.filterMembers = function() { renderMembers(); };

window.openDeleteAllModal = function() {
  $('confirmDeleteAllBtn').disabled=false;
  openModal('deleteAllModal');
};

window.deleteAllMembers = async function() {
  const btn=$('confirmDeleteAllBtn');
  btn.disabled=true; btn.textContent='Deleting...';
  try {
    const snapshot=await getDocs(membersCol);
    await Promise.all(snapshot.docs.map(d=>deleteDoc(doc(db,'members',d.id))));
    showToast('All members deleted successfully','success');
    closeModal('deleteAllModal');
  } catch(err) {
    console.error('Delete all error:',err);
    showToast('Error deleting members: '+err.message,'error');
  } finally { btn.disabled=false; btn.textContent='Yes, Delete All'; }
};

window._openRejoinModal = function(memberId,memberName) {
  $('rejoinMemberId').value         = memberId;
  $('rejoinMemberName').textContent = memberName;
  $('rejoinDate').value             = new Date().toLocaleDateString('en-CA');
  openModal('rejoinModal');
};
window.openRejoinModal = function(memberId) {
  const m=allMembers.find(x=>x.id===memberId);
  window._openRejoinModal(memberId,m?m.name:'Member');
};

window.confirmRejoin = async function() {
  const id=$('rejoinMemberId').value, date=$('rejoinDate').value;
  if (!date) { showToast('Please select a rejoin date','error'); return; }
  if (!id)   { showToast('Invalid member ID','error'); return; }
  try {
    const m=allMembers.find(x=>x.id===id);
    const pkg=m?.package||'1 Month';
    const pid=padPowerId(m?.powerId||'0');
    await updateDoc(doc(db,'members',id),{
      status:'active',
      joinDate:date,
      joinedDate:Timestamp.fromDate(new Date(date+'T00:00:00')),
      lastPayment:Timestamp.fromDate(new Date(date+'T00:00:00'))
    });
    await addDoc(collection(db,'fees'),buildFeeDoc(id,pid,m?.name||'',m?.fee||0,date,pkg));
    showToast('Member rejoined successfully','success');
    closeModal('rejoinModal');
  } catch(err) { console.error('Rejoin error:',err); showToast('Error: '+err.message,'error'); }
};

// ── Toast ─────────────────────────────────────────────────────
function showToast(message,type='success') {
  const container=document.getElementById('toastContainer');
  const toast=document.createElement('div');
  toast.className=`toast ${type}`;
  toast.textContent=message;
  container.appendChild(toast);
  setTimeout(()=>toast.remove(),3500);
}
window.showToast = showToast;

// ── Date formatter ────────────────────────────────────────────
function formatDate(val) {
  if (!val) return '-';
  let d;
  if (val&&typeof val.toDate==='function') d=val.toDate();
  else if (val&&val.seconds)               d=new Date(val.seconds*1000);
  else                                     d=new Date(val);
  if (isNaN(d)) return '-';
  return d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});
}

