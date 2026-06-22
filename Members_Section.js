import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
    getFirestore,
    collection,
    getDocs,
    addDoc,
    getDoc,
    doc,
    query,
    where,
    serverTimestamp,
    onSnapshot,
    enableIndexedDbPersistence
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const firebaseConfig = {
    apiKey:            "AIzaSyCLSv_PjFV0Fygq3eQ7cH6tZoAyvdvHloA",
    authDomain:        "gimbo-adb82.firebaseapp.com",
    projectId:         "gimbo-adb82",
    storageBucket:     "gimbo-adb82.firebasestorage.app",
    messagingSenderId: "278449413041",
    appId:             "1:278449413041:web:e275e41cb2f87d0dc6fb90",
    measurementId:     "G-1DZ1TH1GTY"
};

const app = initializeApp(firebaseConfig);
const db  = getFirestore(app);

// NOTE: Do NOT enable offline persistence — it causes addDoc to appear
// successful locally while the server write is silently pending or failing.
// If you previously called enableIndexedDbPersistence, remove it.

const MODELS_URL   = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model';
const MATCH_THRESH = 0.45;
const COOLDOWN_MS  = 3000;

const TINY_OPTS = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.35 });

const procCanvas  = document.createElement('canvas');
procCanvas.width  = 320;
procCanvas.height = 240;
const procCtx     = procCanvas.getContext('2d');

let modelsLoaded      = false;
let videoStream       = null;
let rafId             = null;
let isDetecting       = false;
let isRunning         = false;
let faceMatcher       = null;
let membersCache      = [];
let todayAtt          = new Map();
let lastMarkTime      = 0;
let noDetectionTimer  = null;
let consecutiveNoFace = 0;
let ovalState         = 'idle';
let isSaving          = false;   // prevent double-save

const video         = document.getElementById('faceVideo');
const canvas        = document.getElementById('faceCanvas');
const ctx           = canvas.getContext('2d');
const idleOverlay   = document.getElementById('idleOverlay');
const statusBar     = document.getElementById('statusBar');
const statusMsg     = document.getElementById('statusMsg');
const resultCard    = document.getElementById('resultCard');
const resultAvatar  = document.getElementById('resultAvatar');
const resultName    = document.getElementById('resultName');
const resultSub     = document.getElementById('resultSub');
const resultBadge   = document.getElementById('resultBadge');
const btnStart      = document.getElementById('btnStart');
const btnStop       = document.getElementById('btnStop');
const modelsLoading = document.getElementById('modelsLoading');
const modelsText    = document.getElementById('modelsText');
const noFaceNotice  = document.getElementById('noFaceNotice');
const toast         = document.getElementById('toast');

// ── helpers ──────────────────────────────────────────────────
function padId(id) { return String(id).trim().padStart(3, '0'); }

function todayStr() {
    const n = new Date();
    return n.getFullYear() + '-'
        + String(n.getMonth() + 1).padStart(2, '0') + '-'
        + String(n.getDate()).padStart(2, '0');
}

function nowStr() {
    const n = new Date();
    return String(n.getHours()).padStart(2, '0') + ':'
        + String(n.getMinutes()).padStart(2, '0');
}

function resolvePowerId(data) {
    for (const k of ['powerId','energonId','energon_id','power_id','memberId','member_id','id']) {
        if (data[k] != null) return padId(data[k]);
    }
    return null;
}

function setStatus(msg, type) {
    statusMsg.textContent = msg;
    statusBar.className   = 'status-bar ' + (type || '');
}

function showToast(msg, type) {
    toast.textContent = msg;
    toast.className   = 'toast show ' + (type || '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toast.classList.remove('show'), 3200);
}

// ── loadModels ────────────────────────────────────────────────
async function loadModels() {
    if (modelsLoaded) return;
    modelsLoading.classList.add('visible');
    modelsText.textContent = 'Loading face detection model...';
    await faceapi.nets.tinyFaceDetector.loadFromUri(MODELS_URL);
    modelsText.textContent = 'Loading landmark model...';
    await faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODELS_URL);
    modelsText.textContent = 'Loading recognition model...';
    await faceapi.nets.faceRecognitionNet.loadFromUri(MODELS_URL);
    modelsLoaded = true;
    modelsLoading.classList.remove('visible');
}

// ── loadFaceData ──────────────────────────────────────────────
async function loadFaceData() {
    modelsLoading.classList.add('visible');

    // Step 1 - members
    modelsText.textContent = 'Loading member info...';
    const membersSnap = await getDocs(collection(db, 'members'));
    membersCache = [];
    membersSnap.forEach(doc => {
        const d = doc.data();
        const rawId = ['powerId','energonId','energon_id','power_id','memberId','member_id']
            .reduce((v, k) => v != null ? v : d[k], null) ?? doc.id;
        membersCache.push({
            docId   : doc.id,
            powerId : padId(rawId),
            name    : d.name || d.memberName || d.fullName || d.full_name || 'Unknown',
            package : d.package || d.plan || '--',
            status  : d.status || 'active'
        });
    });
    console.log('[loadFaceData] members:', membersCache.length, membersCache.map(m => m.powerId));

    // Step 2 - face_data
    modelsText.textContent = 'Loading face descriptors...';
    const faceSnap = await getDocs(collection(db, 'face_data'));
    const labeled  = [];

    faceSnap.forEach(doc => {
        const powerId = padId(doc.id);
        const d      = doc.data();

        let raw = d.faceDescriptor || d.descriptor || d.embedding || null;

        if (!raw) {
            const numericKeys = Object.keys(d)
                .filter(k => /^\d+$/.test(k))
                .sort((a, b) => parseInt(a) - parseInt(b));
            console.log('[loadFaceData] face_data/' + doc.id + ' numeric keys:', numericKeys.length,
                'range:', numericKeys[0], '->', numericKeys[numericKeys.length - 1]);
            if (numericKeys.length >= 128) {
                raw = numericKeys.slice(0, 128).map(k => Number(d[k]));
            }
        }

        if (!raw || raw.length < 128) {
            console.warn('[loadFaceData] face_data/' + doc.id + ': INVALID descriptor len=' + (raw ? raw.length : 0));
            return;
        }

        console.log('[loadFaceData] face_data/' + doc.id + ': OK -> label="' + powerId + '"');
        labeled.push(new faceapi.LabeledFaceDescriptors(powerId, [new Float32Array(raw)]));
    });

    modelsLoading.classList.remove('visible');

    if (!labeled.length) {
        noFaceNotice.classList.add('visible');
        return false;
    }

    faceMatcher = new faceapi.FaceMatcher(labeled, MATCH_THRESH);
    console.log('[loadFaceData] FaceMatcher ready with', labeled.length, 'face(s)');
    return true;
}

// ── listenTodayAttendance ─────────────────────────────────────
function listenTodayAttendance() {
    const q = query(collection(db, 'attendance'), where('date', '==', todayStr()));
    onSnapshot(q, snap => {
        todayAtt.clear();
        snap.forEach(doc => {
            const d   = doc.data();
            const key = resolvePowerId(d);
            if (!key) return;
            const existing = todayAtt.get(key);
            if (!existing || d.status === 'present') {
                todayAtt.set(key, { docId: doc.id, status: d.status || 'absent' });
            }
        });
        console.log('[todayAtt] refreshed:', todayAtt.size, 'entries for', todayStr());
    });
}

// ── showResult ────────────────────────────────────────────────
let resultTimer = null;
function showResult(member, outcome) {
    resultCard.className = 'result-card visible';
    if (outcome === 'marked') {
        resultCard.classList.add('present-c');
        resultAvatar.className  = 'result-avatar av-green';
        resultBadge.className   = 'result-badge badge-ok';
        resultBadge.textContent = 'Present';
    } else if (outcome === 'already') {
        resultCard.classList.add('already-c');
        resultAvatar.className  = 'result-avatar av-blue';
        resultBadge.className   = 'result-badge badge-already';
        resultBadge.textContent = 'Already Marked';
    } else {
        resultCard.classList.add('absent-c');
        resultAvatar.className  = 'result-avatar';
        resultBadge.className   = 'result-badge badge-no';
        resultBadge.textContent = 'No Match';
    }
    resultAvatar.textContent = member ? member.name.charAt(0).toUpperCase() : '?';
    resultName.textContent   = member ? member.name : 'Unknown Face';
    resultSub.textContent    = member
        ? 'ID: ' + member.powerId + ' | ' + member.package + ' | ' + nowStr()
        : 'Not found in database';
    clearTimeout(resultTimer);
    resultTimer = setTimeout(() => resultCard.classList.remove('visible'), 5000);
}

// ── drawOval ──────────────────────────────────────────────────
function drawOval(color, glowColor) {
    const cx = canvas.width / 2, cy = canvas.height / 2;
    const rx = canvas.width * 0.28, ry = canvas.height * 0.40;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth   = 3;
    ctx.shadowColor = glowColor;
    ctx.shadowBlur  = 18;
    ctx.stroke();
    ctx.shadowBlur  = 0;
    ctx.font        = '600 13px Inter, sans-serif';
    ctx.fillStyle   = color;
    ctx.textAlign   = 'center';
    ctx.fillText('Align face in oval', cx, cy + ry + 22);
}

// ── stopCamera ────────────────────────────────────────────────
function stopCamera() {
    isRunning = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    clearTimeout(noDetectionTimer);
    noDetectionTimer = null;
    if (videoStream) {
        videoStream.getTracks().forEach(t => t.stop());
        videoStream = null;
    }
    video.srcObject = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    idleOverlay.classList.remove('hidden');
    btnStart.style.display = '';
    btnStart.disabled      = false;
    btnStart.innerHTML     = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="5 3 19 12 5 21 5 3"/></svg> Start Camera';
    btnStop.disabled       = true;
    ovalState              = 'idle';
}

function resetNoDetectionTimer() {
    clearTimeout(noDetectionTimer);
    noDetectionTimer = setTimeout(() => {
        setStatus('No face detected for 20s -- camera off', 'fail');
        showToast('Camera auto-stopped', 'error');
        setTimeout(stopCamera, 800);
    }, 20000);
}

// ── detection loop ────────────────────────────────────────────
const INFER_INTERVAL_MS = 150;
let lastInferTime = 0;

function loop(ts) {
    if (!isRunning) return;
    rafId = requestAnimationFrame(loop);
    if (!video.videoWidth || !video.videoHeight) return;

    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
        canvas.width  = video.videoWidth;
        canvas.height = video.videoHeight;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawOval(
        ovalState === 'found' ? 'rgba(0,255,136,0.9)' : 'rgba(255,58,74,0.85)',
        ovalState === 'found' ? 'rgba(0,255,136,0.5)' : 'rgba(255,58,74,0.5)'
    );

    if (isDetecting || (ts - lastInferTime) < INFER_INTERVAL_MS) return;
    lastInferTime = ts;
    isDetecting   = true;

    procCtx.drawImage(video, 0, 0, 320, 240);
    faceapi
        .detectSingleFace(procCanvas, TINY_OPTS)
        .withFaceLandmarks(true)
        .withFaceDescriptor()
        .then(det => runMatch(det))
        .catch(err => console.warn('[loop] detect err:', err))
        .finally(() => { isDetecting = false; });
}

// ── saveAttendance ────────────────────────────────────────────
// Isolated async function — any error here surfaces clearly in console
async function saveAttendance(powerId, memberName) {
    const record = {
        powerId  : powerId,
        name     : memberName,
        date     : todayStr(),
        status   : 'present',
        checkIn  : nowStr(),
        time     : nowStr(),
        timestamp: serverTimestamp()
    };

    console.log('[saveAttendance] attempting write to attendance collection...');
    console.log('[saveAttendance] record:', JSON.stringify({ ...record, timestamp: 'SERVER' }));

    // addDoc returns a DocumentReference once the server confirms the write
    const docRef = await addDoc(collection(db, 'attendance'), record);
    console.log('[saveAttendance] SUCCESS - docId:', docRef.id);

    // Verify: read back the doc to confirm it actually exists on the server
    const snap = await getDoc(doc(db, 'attendance', docRef.id));
    if (snap.exists()) {
        console.log('[saveAttendance] VERIFIED on server:', snap.data());
    } else {
        console.error('[saveAttendance] Write appeared to succeed but doc not found on read-back!');
    }

    return docRef.id;
}

// ── runMatch ──────────────────────────────────────────────────
async function runMatch(det) {
    if (!det) {
        consecutiveNoFace++;
        if (consecutiveNoFace >= 3) {
            ovalState = 'searching';
            setStatus('No face -- place your face inside the oval', '');
        }
        return;
    }

    consecutiveNoFace = 0;
    resetNoDetectionTimer();
    ovalState = 'found';
    setStatus('Face detected -- matching...', 'scanning');

    if (!faceMatcher) { console.warn('[runMatch] faceMatcher not ready'); return; }
    if (isSaving) { console.log('[runMatch] save already in progress, skipping'); return; }
    if (Date.now() - lastMarkTime < COOLDOWN_MS) return;

    const match = faceMatcher.findBestMatch(det.descriptor);
    console.log('[runMatch] label="' + match.label + '" distance=' + match.distance.toFixed(4));

    if (match.label === 'unknown' || match.distance > MATCH_THRESH) {
        setStatus('No match (dist: ' + match.distance.toFixed(3) + ')', 'fail');
        showResult(null, 'fail');
        showToast('Face not recognised', 'error');
        lastMarkTime = Date.now();
        return;
    }

    const powerId = match.label;
    const member = membersCache.find(m => m.powerId === powerId) || null;
    console.log('[runMatch] powerId="' + powerId + '" member=' + (member ? member.name : 'not in members'));

    // Already marked today?
    const existing = todayAtt.get(powerId);
    if (existing && existing.status === 'present') {
        const dn = member ? member.name : 'Member ' + powerId;
        setStatus(dn + ' -- already marked today', 'found');
        showResult(member || { name: 'Member ' + powerId, powerId: powerId, package: '--' }, 'already');
        showToast(dn + ' -- Already marked', 'info');
        lastMarkTime = Date.now();
        return;
    }

    // Lock to prevent duplicate saves during async operation
    isSaving     = true;
    lastMarkTime = Date.now();

    const memberName = member ? member.name : 'Member ' + powerId;
    const fallback   = { name: memberName, powerId: powerId, package: '--' };

    // Show UI immediately (before DB write — so user sees feedback regardless)
    setStatus('Saving attendance for ' + memberName + '...', 'scanning');

    try {
        const savedDocId = await saveAttendance(powerId, memberName);

        // DB write confirmed — now update UI to success
        setStatus('Marked Present: ' + memberName, 'found');
        showResult(member || fallback, 'marked');
        showToast('Marked Present: ' + memberName, 'success');
        console.log('[runMatch] all done. Stopping camera in 2.5s');
        setTimeout(stopCamera, 2500);

    } catch (err) {
        console.error('[runMatch] SAVE FAILED:', err.code, '|', err.message, err);
        setStatus('DB Error: ' + (err.code || err.message), 'fail');
        showToast('Save failed: ' + (err.code || err.message), 'error');
        // Show "marked" UI anyway so user knows face was recognised — they can retry
        showResult(member || fallback, 'marked');
    } finally {
        isSaving = false;
    }
}

// ── button listeners ──────────────────────────────────────────
btnStart.addEventListener('click', async () => {
    btnStart.disabled  = true;
    btnStart.innerHTML = '<div class="spinner" style="width:16px;height:16px;border-width:2px;flex-shrink:0;"></div> Starting...';
    try {
        await loadModels();
        const ok = await loadFaceData();
        listenTodayAttendance();

        videoStream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }
        });
        video.srcObject = videoStream;
        await video.play();

        idleOverlay.classList.add('hidden');
        btnStart.style.display = 'none';
        btnStop.disabled       = false;

        if (!ok) {
            setStatus('No face data -- register members first', 'fail');
            return;
        }

        isRunning         = true;
        consecutiveNoFace = 0;
        lastInferTime     = 0;
        ovalState         = 'searching';
        resetNoDetectionTimer();
        setStatus('Scanning... place your face in the oval', 'scanning');
        rafId = requestAnimationFrame(loop);

    } catch (err) {
        console.error('[btnStart] error:', err);
        setStatus('Camera error: ' + err.message, 'fail');
        showToast('Camera access denied', 'error');
        btnStart.disabled  = false;
        btnStart.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="5 3 19 12 5 21 5 3"/></svg> Start Camera';
    }
});

btnStop.addEventListener('click', () => {
    stopCamera();
    resultCard.classList.remove('visible');
    setStatus('Camera stopped', '');
});
