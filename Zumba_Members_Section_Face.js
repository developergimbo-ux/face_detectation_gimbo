// Zumba_Members_Section_Face.js
// Face attendance for Zumba class
// Collections used:
//   zumba_members     — member profiles (powerId is the key)
//   zumba_face_data   — face descriptors, doc ID = powerId
//   zumba_attendance  — attendance records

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
    onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// ── Firebase config (Zumba project) ──────────────────────────────────────────
// NOTE: Update this to your Zumba Firebase project config if different
const firebaseConfig = {
    apiKey:            "AIzaSyCLSv_PjFV0Fygq3eQ7cH6tZoAyvdvHloA",
    authDomain:        "gimbo-adb82.firebaseapp.com",
    projectId:         "gimbo-adb82",
    storageBucket:     "gimbo-adb82.firebasestorage.app",
    messagingSenderId: "278449413041",
    appId:             "1:278449413041:web:e275e41cb2f87d0dc6fb90",
    measurementId:     "G-1DZ1TH1GTY"
};

const app = initializeApp(firebaseConfig, 'zumba-face');  // named instance avoids conflict
const db  = getFirestore(app);

// ── Constants ─────────────────────────────────────────────────────────────────
const MODELS_URL   = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model';
const MATCH_THRESH = 0.45;
const COOLDOWN_MS  = 3000;

const TINY_OPTS = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.35 });

const procCanvas  = document.createElement('canvas');
procCanvas.width  = 320;
procCanvas.height = 240;
const procCtx     = procCanvas.getContext('2d');

// ── State ─────────────────────────────────────────────────────────────────────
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
let isSaving          = false;

// ── DOM refs ──────────────────────────────────────────────────────────────────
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

// ── Helpers ───────────────────────────────────────────────────────────────────
function padId(id) {
    const s = String(id).trim();
    // Preserve alphabetic prefix (e.g. "Z001") — only pad pure numeric IDs
    const match = s.match(/^([A-Za-z]*)(\d+)$/);
    if (match) return match[1] + String(parseInt(match[2])).padStart(3, '0');
    return s;
}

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
    for (const k of ['powerId', 'energonId', 'energon_id', 'power_id', 'memberId', 'member_id', 'id']) {
        if (data[k] != null) return padId(String(data[k]));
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

// ── Draw oval guide on canvas ─────────────────────────────────────────────────
function drawOval(strokeColor, glowColor) {
    const w = canvas.width, h = canvas.height;
    const rx = w * 0.28, ry = h * 0.40;
    const cx = w / 2,    cy = h / 2;
    ctx.save();
    ctx.shadowColor = glowColor;
    ctx.shadowBlur  = 18;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth   = 3;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
}

// ── loadModels ────────────────────────────────────────────────────────────────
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

// ── loadFaceData — reads zumba_members + zumba_face_data ──────────────────────
async function loadFaceData() {
    modelsLoading.classList.add('visible');

    // Step 1 — zumba_members
    modelsText.textContent = 'Loading Zumba member info...';
    const membersSnap = await getDocs(collection(db, 'zumba_members'));
    membersCache = [];
    membersSnap.forEach(snap => {
        const d = snap.data();
        const rawId = ['powerId', 'energonId', 'energon_id', 'power_id', 'memberId', 'member_id']
            .reduce((v, k) => v != null ? v : d[k], null) ?? snap.id;
        membersCache.push({
            docId   : snap.id,
            powerId : padId(String(rawId)),   // preserves Z001 prefix correctly
            name    : d.name || d.memberName || d.fullName || d.full_name || 'Unknown',
            package : d.package || d.plan || '--',
            status  : d.status || 'active'
        });
    });
    console.log('[Zumba loadFaceData] zumba_members:', membersCache.length,
        membersCache.map(m => m.powerId));

    // Step 2 — zumba_face_data
    modelsText.textContent = 'Loading Zumba face descriptors...';
    const faceSnap = await getDocs(collection(db, 'zumba_face_data'));
    const labeled  = [];

    faceSnap.forEach(snap => {
        const powerId = padId(snap.id);   // "Z001" → "Z001", "1" → "001"
        const d       = snap.data();

        let raw = d.faceDescriptor || d.descriptor || d.embedding || null;

        // Support numeric-keyed maps (Firestore array-as-object)
        if (!raw) {
            const numericKeys = Object.keys(d)
                .filter(k => /^\d+$/.test(k))
                .sort((a, b) => parseInt(a) - parseInt(b));
            if (numericKeys.length >= 128) {
                raw = numericKeys.slice(0, 128).map(k => Number(d[k]));
            }
        }

        if (!raw || raw.length < 128) {
            console.warn('[Zumba loadFaceData] zumba_face_data/' + snap.id
                + ': INVALID/missing descriptor len=' + (raw ? raw.length : 0));
            return;
        }

        console.log('[Zumba loadFaceData] zumba_face_data/' + snap.id + ': OK -> label="' + powerId + '"');
        labeled.push(new faceapi.LabeledFaceDescriptors(powerId, [new Float32Array(raw)]));
    });

    modelsLoading.classList.remove('visible');

    if (!labeled.length) {
        noFaceNotice.classList.add('visible');
        return false;
    }

    faceMatcher = new faceapi.FaceMatcher(labeled, MATCH_THRESH);
    console.log('[Zumba loadFaceData] FaceMatcher ready with', labeled.length, 'face(s)');
    return true;
}

// ── listenTodayAttendance — watches zumba_attendance ─────────────────────────
function listenTodayAttendance() {
    const q = query(collection(db, 'zumba_attendance'), where('date', '==', todayStr()));
    onSnapshot(q, snap => {
        todayAtt.clear();
        snap.forEach(d => {
            const data = d.data();
            const key  = resolvePowerId(data);
            if (!key) return;
            const existing = todayAtt.get(key);
            if (!existing || data.status === 'present') {
                todayAtt.set(key, { docId: d.id, status: data.status || 'absent' });
            }
        });
        console.log('[Zumba todayAtt] refreshed:', todayAtt.size, 'entries for', todayStr());
    });
}

// ── showResult ────────────────────────────────────────────────────────────────
let resultTimer = null;
function showResult(member, outcome) {
    resultCard.className = 'result-card visible';
    if (outcome === 'marked') {
        resultCard.classList.add('present-c');
        resultAvatar.className  = 'result-avatar av-green';
        resultBadge.className   = 'result-badge badge-ok';
        resultBadge.textContent = '✓ Present';
    } else if (outcome === 'already') {
        resultCard.classList.add('already-c');
        resultAvatar.className  = 'result-avatar av-blue';
        resultBadge.className   = 'result-badge badge-already';
        resultBadge.textContent = 'Already Marked';
    } else {
        resultCard.classList.add('absent-c');
        resultAvatar.className  = 'result-avatar';
        resultBadge.className   = 'result-badge badge-no';
        resultBadge.textContent = '✗ No Match';
    }

    if (member) {
        resultAvatar.textContent = (member.name || '?').charAt(0).toUpperCase();
        resultName.textContent   = member.name || 'Unknown';
        resultSub.textContent    = `Zumba • Power ID: ${member.powerId} • ${member.package}`;
    } else {
        resultAvatar.textContent = '?';
        resultName.textContent   = 'Unrecognised Face';
        resultSub.textContent    = 'Not in Zumba member database';
    }

    clearTimeout(resultTimer);
    resultTimer = setTimeout(() => resultCard.classList.remove('visible'), 8000);
}

// ── stopCamera ────────────────────────────────────────────────────────────────
function stopCamera() {
    isRunning  = false;
    isSaving   = false;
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
        setStatus('No face detected for 20s — camera off', 'fail');
        showToast('Camera auto-stopped', 'error');
        setTimeout(stopCamera, 800);
    }, 20000);
}

// ── Detection loop ────────────────────────────────────────────────────────────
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
        ovalState === 'found' ? 'rgba(0,255,136,0.9)' : 'rgba(255,107,0,0.85)',
        ovalState === 'found' ? 'rgba(0,255,136,0.5)' : 'rgba(255,107,0,0.5)'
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
        .catch(err => console.warn('[Zumba loop] detect err:', err))
        .finally(() => { isDetecting = false; });
}

// ── saveAttendance — writes to zumba_attendance ───────────────────────────────
async function saveAttendance(powerId, memberName) {
    const record = {
        powerId  : powerId,
        name     : memberName,
        date     : todayStr(),
        status   : 'present',
        checkIn  : nowStr(),
        time     : nowStr(),
        timestamp: serverTimestamp(),
        source   : 'face_scan'    // tag so you can tell face vs manual entry
    };

    console.log('[Zumba saveAttendance] writing to zumba_attendance...');
    const docRef = await addDoc(collection(db, 'zumba_attendance'), record);
    console.log('[Zumba saveAttendance] SUCCESS docId:', docRef.id);

    // Verify server write
    const snap = await getDoc(doc(db, 'zumba_attendance', docRef.id));
    if (snap.exists()) {
        console.log('[Zumba saveAttendance] VERIFIED on server:', snap.data());
    } else {
        console.error('[Zumba saveAttendance] Write appeared to succeed but doc not found!');
    }

    return docRef.id;
}

// ── runMatch ──────────────────────────────────────────────────────────────────
async function runMatch(det) {
    if (!det) {
        consecutiveNoFace++;
        if (consecutiveNoFace >= 3) {
            ovalState = 'searching';
            setStatus('No face — place your face inside the oval', '');
        }
        return;
    }

    consecutiveNoFace = 0;
    resetNoDetectionTimer();
    ovalState = 'found';
    setStatus('Face detected — matching...', 'scanning');

    if (!faceMatcher) { console.warn('[Zumba runMatch] faceMatcher not ready'); return; }
    if (isSaving)     { console.log('[Zumba runMatch] save in progress, skipping'); return; }
    if (Date.now() - lastMarkTime < COOLDOWN_MS) return;

    const match = faceMatcher.findBestMatch(det.descriptor);
    console.log('[Zumba runMatch] label="' + match.label + '" distance=' + match.distance.toFixed(4));

    if (match.label === 'unknown' || match.distance > MATCH_THRESH) {
        setStatus('No match (dist: ' + match.distance.toFixed(3) + ')', 'fail');
        showResult(null, 'fail');
        showToast('Face not recognised', 'error');
        lastMarkTime = Date.now();
        return;
    }

    const powerId = match.label;
    const member  = membersCache.find(m => m.powerId === powerId) || null;
    console.log('[Zumba runMatch] powerId="' + powerId + '" member=' + (member ? member.name : 'not in zumba_members'));

    // Already marked today?
    const existing = todayAtt.get(powerId);
    if (existing && existing.status === 'present') {
        const dn = member ? member.name : 'Member ' + powerId;
        setStatus(dn + ' — already marked today', 'found');
        showResult(member || { name: dn, powerId, package: '--' }, 'already');
        showToast(dn + ' — Already marked ✓', 'info');
        lastMarkTime = Date.now();
        return;
    }

    // Lock to prevent duplicate saves
    isSaving     = true;
    lastMarkTime = Date.now();

    const memberName = member ? member.name : 'Member ' + powerId;
    const fallback   = { name: memberName, powerId, package: '--' };

    setStatus('Saving Zumba attendance for ' + memberName + '...', 'scanning');

    try {
        await saveAttendance(powerId, memberName);
        setStatus('Marked Present: ' + memberName, 'found');
        showResult(member || fallback, 'marked');
        showToast('Zumba Attendance Marked: ' + memberName, 'success');
        console.log('[Zumba runMatch] done. Stopping camera in 2.5s');
        setTimeout(stopCamera, 2500);

    } catch (err) {
        console.error('[Zumba runMatch] SAVE FAILED:', err.code, '|', err.message, err);
        setStatus('DB Error: ' + (err.code || err.message), 'fail');
        showToast('Save failed: ' + (err.code || err.message), 'error');
        showResult(member || fallback, 'marked');
    } finally {
        isSaving = false;
    }
}

// ── Button listeners ──────────────────────────────────────────────────────────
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
            setStatus('No Zumba face data — register members first', 'fail');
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
        console.error('[Zumba btnStart] error:', err);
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
