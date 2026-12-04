/* ==========================================================================
   TENNIS SMART TRAINING 3D - APP LOGIC
   ========================================================================== */

// --- LOADER HELPER ---
function showLoader() {
    const loader = document.getElementById('app-loader');
    if (loader) loader.style.display = 'flex';
}

function hideLoader() {
    const loader = document.getElementById('app-loader');
    if (loader) loader.style.display = 'none';
}

// --- TOAST HELPER ---
function showToast(message, type = 'success') {
    const toast = document.getElementById('app-toast');
    if (!toast) return;
    toast.textContent = message;
    
    toast.className = 'toast-container toast-show';
    /* if (type === 'error') {
        toast.classList.add('toast-error');
    } else {
        toast.classList.add('toast-success');
    }*/

    setTimeout(() => {
        toast.className = toast.className.replace('toast-show', '').trim();
    }, 3000);
}

// --- API HELPER ---
const API_URL = 'https://smarttenis.pjokserver.my.id/api';

async function fetchAPI(endpoint, method = 'GET', body = null) {
    showLoader();
    try {
        const options = {
            method,
            headers: { 'Content-Type': 'application/json' }
        };
        if (body) {
            options.body = JSON.stringify(body);
        }
        const response = await fetch(`${API_URL}/${endpoint}`, options);
        if (!response.ok) {
            console.error(`API Error on ${endpoint}:`, await response.text());
            return [];
        }
        return await response.json();
    } catch (e) {
        console.error(`Network Error on ${endpoint}:`, e);
        return [];
    } finally {
        hideLoader();
    }
}

// --- STATE APLIKASI ---
let currentRole = null; // 'atlet' atau 'pelatih'
let chartMingguan = null; // Menyimpan instance Chart.js
let chartRadar = null;

let scene3D, camera3D, renderer3D; // Instance Three.js

// Buat instance global agar bisa diakses oleh tombol kontrol
let materi3DViewer = null;

// --- PENGATURAN TOGGLE PRELOADER 3D & CACHE SERVICE WORKER ---
// Default: nonaktif ('false'). Aktifkan lewat setPreloader3D(true) / setCache3D(true) atau togglePreloader3D() / toggleCache3D()
const STORAGE_KEY_PRELOADER_3D = 'enable_3d_preloader';
const STORAGE_KEY_CACHE_3D = 'enable_3d_cache';

function isPreloader3DEnabled() {
    return localStorage.getItem(STORAGE_KEY_PRELOADER_3D) === 'true';
}

function isCache3DEnabled() {
    return localStorage.getItem(STORAGE_KEY_CACHE_3D) === 'true';
}

async function setCache3D(enabled) {
    const nextState = Boolean(enabled);
    localStorage.setItem(STORAGE_KEY_CACHE_3D, String(nextState));

    if (!('serviceWorker' in navigator)) {
        return nextState;
    }

    if (nextState) {
        try {
            await navigator.serviceWorker.register('sw.js');
            console.log('[ServiceWorker] Registrasi berhasil (Cache 3D aktif).');
        } catch (err) {
            console.warn('[ServiceWorker] Registrasi gagal:', err);
        }
    } else {
        try {
            const registrations = await navigator.serviceWorker.getRegistrations();
            await Promise.all(registrations.map(reg => reg.unregister()));

            if ('caches' in window) {
                const cacheNames = await caches.keys();
                await Promise.all(cacheNames.map(name => caches.delete(name)));
            }
            console.log('[ServiceWorker] Dinonaktifkan dan cache dibersihkan.');
        } catch (err) {
            console.warn('[ServiceWorker] Gagal menonaktifkan/membersihkan cache:', err);
        }
    }

    return nextState;
}

async function toggleCache3D(forceState) {
    const targetState = typeof forceState === 'boolean' ? forceState : !isCache3DEnabled();
    return await setCache3D(targetState);
}

async function setPreloader3D(enabled) {
    const nextState = Boolean(enabled);
    localStorage.setItem(STORAGE_KEY_PRELOADER_3D, String(nextState));

    const overlay = document.getElementById('preload-overlay');
    if (nextState) {
        await runPreloader();
    } else if (overlay) {
        overlay.style.display = 'none';
    }

    return nextState;
}

async function togglePreloader3D(forceState) {
    const targetState = typeof forceState === 'boolean' ? forceState : !isPreloader3DEnabled();
    return await setPreloader3D(targetState);
}

window.isPreloader3DEnabled = isPreloader3DEnabled;
window.isCache3DEnabled = isCache3DEnabled;
window.setPreloader3D = setPreloader3D;
window.togglePreloader3D = togglePreloader3D;
window.setCache3D = setCache3D;
window.toggleCache3D = toggleCache3D;

// --- INISIALISASI SAAT HALAMAN DIMUAT ---
document.addEventListener("DOMContentLoaded", async () => {
    initNavigation();
    initAuth();

    // 0. Service Worker & Cache 3D (sesuai status toggle, default nonaktif)
    if (isCache3DEnabled()) {
        await setCache3D(true);
    } else {
        await setCache3D(false);
    }

    // 1. Preloader 3D (sesuai status toggle, default nonaktif)
    if (isPreloader3DEnabled()) {
        await runPreloader();
    } else {
        const overlay = document.getElementById('preload-overlay');
        if (overlay) overlay.style.display = 'none';
    }

    // 2. Lanjutkan ke pengecekan sesi (akan masuk ke Login atau Dashboard)
    checkExistingSession();
});

async function runPreloader() {
    const overlay = document.getElementById('preload-overlay');
    const bar = document.getElementById('preload-progress-bar');
    const text = document.getElementById('preload-text');

    if (!overlay) return;
    
    // Tampilkan layar loading
    overlay.style.display = 'flex';

    // Daftar aset model 3D utama dari folder fullView
    const filesToLoad = [
        "./fullView/karakter_atlet.glb",
        "./fullView/raket_tenis.glb",
        "./fullView/Tennis_mixamo.fbx",
        "./fullView/karakter_atlet2.glb"
    ];
    const totalFiles = filesToLoad.length;
    let loadedFiles = 0;

    // Fungsi fetch tunggal dengan timeout (Fail-Safe) - ditingkatkan menjadi 60 detik per file
    const fetchWithTimeout = (url, timeout = 60000) => {
        return Promise.race([
            fetch(url, { cache: "force-cache" }), // Meminta browser menyimpan ke cache
            new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), timeout))
        ]);
    };

    // Waktu tunggu batas atas keseluruhan (Fail-Safe 2) - ditingkatkan menjadi 120 detik
    let isBypassed = false;
    const masterTimeout = setTimeout(() => {
        isBypassed = true;
        console.warn("[PRELOADER] Waktu habis (120 detik). Mem-bypass preloader.");
        overlay.style.display = 'none';
    }, 120000);

    // Iterasi loading
    for (const url of filesToLoad) {
        if (isBypassed) break;
        try {
            const response = await fetchWithTimeout(url);
            if (!response.ok) throw new Error(`HTTP Error: ${response.status}`);
            // Mengambil blob agar dipastikan terunduh 100% ke cache
            await response.blob(); 
        } catch (error) {
            console.error(`[PRELOADER] Gagal memuat ${url} (Abaikan - Soft Fail):`, error);
        } finally {
            if (!isBypassed) {
                loadedFiles++;
                const percentage = Math.round((loadedFiles / totalFiles) * 100);
                bar.style.width = percentage + '%';
                text.textContent = `Memuat Aset 3D... ${percentage}% (${loadedFiles} / ${totalFiles})`;
            }
        }
    }

    // Pembersihan jika selesai normal
    if (!isBypassed) {
        clearTimeout(masterTimeout);
        // Beri jeda sedikit agar 100% terlihat
        await new Promise(resolve => setTimeout(resolve, 500));
        overlay.style.display = 'none';
    }
}

// FUNGSI UNTUK MENGECEK SESI
function checkExistingSession() {
    const savedSession = JSON.parse(sessionStorage.getItem('app_session'));
    
    // Jika ada data sesi yang tersimpan
    if (savedSession && savedSession.id_user) {
        currentRole = savedSession.role; // Kembalikan state global currentRole
        
        // Arahkan ke dashboard yang sesuai dan atur tampilan menu
        if (currentRole === 'atlet') {
            setupAthleteMenu();
            navigateTo('view-athlete-home');
        } else if (currentRole === 'pelatih') {
            setupCoachMenu();
            navigateTo('view-coach-home');
        }
    } else {
        // Jika tidak ada sesi, pastikan berada di halaman login
        navigateTo('view-login');
    }
}

/* ==========================================================================
   1. SISTEM NAVIGASI SPA & DROPDOWN MENU
   ========================================================================== */
   function initNavigation() {
    const menuBtn = document.getElementById('menu-btn');
    const dropdownMenu = document.getElementById('dropdown-menu');
    const navLinks = document.querySelectorAll('.nav-link');

    // Toggle Dropdown Menu
    menuBtn.addEventListener('click', () => {
        dropdownMenu.classList.toggle('show');
    });

    // Pindah Halaman SPA
    navLinks.forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            const targetView = e.target.getAttribute('data-target');
            navigateTo(targetView);
            dropdownMenu.classList.remove('show'); // Tutup menu setelah klik
        });
    });

    // Tutup dropdown jika klik di luar area
    window.addEventListener('click', (e) => {
        if (!menuBtn.contains(e.target) && !dropdownMenu.contains(e.target)) {
            dropdownMenu.classList.remove('show');
        }
    });
}

async function navigateTo(viewId) {
    // Sembunyikan semua view
    document.querySelectorAll('.view-section').forEach(section => {
        section.classList.remove('active');
    });
    
    // Tampilkan view target
    document.getElementById(viewId).classList.add('active');


            // Atur visibilitas Header/Navbar
        const header = document.getElementById('main-header');
        if (viewId === 'view-login') {
            header.style.display = 'none';
        } else {
            header.style.display = 'flex';

        // Render data spesifik saat halaman dibuka
        if (viewId === 'view-athlete-home') await renderAthleteHome();
        if (viewId === 'view-coach-home') await renderCoachHome();
        if (viewId === 'view-coach-training') await renderCoachTrainingList();
        if (viewId === 'view-training') await renderTrainingList();
        if (viewId === 'view-assessment') await renderAssessmentForm();
        //if (viewId === 'view-progress') await renderAthleteProgress(); // <--- TAMBAHKAN BARIS INI
        // Di dalam navigateTo(viewId)
        if (viewId === 'view-progress') {
            const session = JSON.parse(sessionStorage.getItem('app_session'));
            keatas();
            if (session && session.role === 'atlet') {
                await renderProgressDetail(session.id_user, false); // Atlet langsung ke rinciannya sendiri
            } else if (session && session.role === 'pelatih') {
                await renderCoachProgressList(); // Pelatih masuk ke daftar list dulu
            }
        }
        if (viewId === 'view-account') await renderAccountForm();
        if (viewId === 'view-evaluation') await renderEvaluation();
        
        // TAMBAHKAN BARIS INI:
        if (viewId === 'view-material-3d') {
            renderMaterial3D();
        } else {
            stopMateriVideo();
        }


    }
}

async function renderEvaluation() {
    const btnSubmit = document.getElementById('btn-submit-eval');
    const cancelEval = document.getElementById('cancelEval');
    await renderEval();

    cancelEval.onclick = () => {
        tutupEvalForm();
    }
    
    btnSubmit.onclick = async () => {
        const session = JSON.parse(sessionStorage.getItem('app_session'));
        if (!session) {
            showToast('⚠️ Anda harus login untuk mengisi evaluasi.', 'error');
            return;
        }

        // Ambil nilai dari form
        const evalData = {
            id_evaluasi: 'EVAL-' + Date.now(),
            user_id: session.id_user,
            tanggal: dayjs().format('YYYY-MM-DD HH:mm:ss'),
            latihan_mudah: document.getElementById('eval-mudah').value,
            teknik_stabil: document.getElementById('eval-stabil').value,
            keluhan_nyeri: document.getElementById('eval-nyeri').value,
            catatan_pelatih: ""
        };

        await fetchAPI('tb_evaluasi_mingguan', 'POST', evalData);

        // Berikan notifikasi sukses
        showToast('✅ Evaluasi mingguan berhasil dikirim! Terima kasih atas feedback Anda.', 'success');
        
        // Tutup form
        tutupEvalForm();

        await renderEval();

        
        // Opsional: Alihkan ke beranda setelah submit
        //navigateTo('view-athlete-home');
    };
}

function tutupEvalForm(){
    let evalForm = document.getElementById('eval-form');
    evalForm.style.display = "none";
    evalForm.reset()
}

function bukaEvalForm(){
    let evalForm = document.getElementById('eval-form');
    evalForm.style.display = "block";
}

async function renderEval(){
    let evalRender = document.getElementById('evalRender');

    const session = JSON.parse(sessionStorage.getItem('app_session'));
    let dataEvaluasi = await fetchAPI('tb_evaluasi_mingguan') || [];
    dataEvaluasi = dataEvaluasi.filter((item) => item.user_id === session.id_user);

    let body = ``;

    let n = 1;
    for(let i = dataEvaluasi.length-1; i >= 0; i--){
    //dataEvaluasi.forEach((item,index)=>{
        let item = dataEvaluasi[i];
        body += `
        <tr>
            <td>${n++}</td>
            <td>${dayjs(item.tanggal).format('DD/MM/YYYY')}</td>
            <td>${item.latihan_mudah}</td>
            <td>${item.teknik_stabil}</td>
            <td>${item.keluhan_nyeri}</td>
        </tr>
        `
    };
    evalRender.innerHTML = body;
}

// ==========================================================================
// MODUL PROGRESS MINGGUAN (PELATIH & ATLET)
// ==========================================================================

// --- FUNGSI 1: TAMPILKAN TABEL DAFTAR ATLET UNTUK PELATIH ---
async function renderCoachProgressList() {
    document.getElementById('progress-list-container').style.display = 'block';
    document.getElementById('progress-detail-container').style.display = 'none';

    const usersDB = await fetchAPI('tb_users') || [];
    const daftarAtlet = usersDB.filter(u => u.role === 'atlet');
    const tbody = document.getElementById('tbody-progress-list');
    tbody.innerHTML = '';

    if (daftarAtlet.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;">Belum ada atlet.</td></tr>';
        return;
    }

    daftarAtlet.forEach((atlet, index) => {
        tbody.innerHTML += `
        <tr>
        <td style="text-align:center;">${index + 1}</td>
        <td><strong>${atlet.nama}</strong></td>
        <td><span class="badge">${atlet.level || 'Beginner 1'}</span></td>
        <td style="text-align:center;">
        <button class="btn-secondary btn-lihat-rincian" data-id="${atlet.id_user}" style="font-size:0.8rem; border-radius:4px;">
        <i class="fas fa-chart-line"></i> Rincian
        </button>
        </td>
        </tr>
        `;
    });

    // Di dalam renderCoachProgressList(), tepat setelah proses forEach pengisian tbody:
    
    if ($.fn.DataTable.isDataTable('#table-progress-list')) { // Asumsi ID tabelnya diberi id="table-progress-list" di HTML
        $('#table-progress-list').DataTable().destroy();
    }
    
    $('#table-progress-list').DataTable({
        scrollX: true,
        bLengthChange: false,
        language: { search: "Cari Nama:" }
    });

    // Pasang Event Listener Tombol Rincian
    document.querySelectorAll('.btn-lihat-rincian').forEach(btn => {
        btn.onclick = () => {
            const atletId = btn.getAttribute('data-id');
            renderProgressDetail(atletId, true); // Panggil fungsi detail dengan mode Pelatih
        };
    });
}

// --- FUNGSI 2: TAMPILKAN RINCIAN PROGRESS (Dipakai Atlet & Pelatih) ---
// Variabel global sementara untuk chart di halaman progress
let chartProgressLine = null;
let chartProgressRadar = null;

async function renderProgressDetail(targetUserId, isCoachView) {
    const session = JSON.parse(sessionStorage.getItem('app_session'));
    const usersDB = await fetchAPI('tb_users') || [];
    const atletData = usersDB.find(u => u.id_user === targetUserId);

    if(!atletData) return;

    // 1. Atur Visibilitas Kontainer
    document.getElementById('progress-list-container').style.display = 'none';
    const detailContainer = document.getElementById('progress-detail-container');
    detailContainer.style.display = 'block';

    const btnBack = document.getElementById('btn-back-progress-list');
    const bioCard = document.getElementById('progress-biodata-card');
    const radarCard = document.getElementById('progress-radar-card');

    // 2. Sesuaikan UI Berdasarkan Peran
    if (isCoachView) {
        document.getElementById('progress-detail-title').textContent = `Progress: ${atletData.nama}`;
        btnBack.style.display = 'inline-block';
        bioCard.style.display = 'block';
        radarCard.style.display = 'block'; 
        
        bioCard.innerHTML = `
            <p style="margin-bottom:5px;"><strong>Usia / Tinggi:</strong> ${atletData.usia} Thn / ${atletData.tinggi_cm} cm</p>
            <p style="margin-bottom:5px;"><strong>Level Terkini:</strong> <span style="color:var(--secondary-green); font-weight:bold;">${atletData.level}</span></p>
            <p style="margin-bottom:0;"><strong>Kekurangan:</strong> <span style="color:var(--danger);">${atletData.kelemahanUtama}</span></p>
        `;
        btnBack.onclick = () => renderCoachProgressList();
    } else {
        document.getElementById('progress-detail-title').textContent = `Progress Anda`;
        btnBack.style.display = 'none';
        bioCard.style.display = 'none';
        radarCard.style.display = 'none'; 
    }

    // 3. Tarik & Susun Data Riwayat Tabel
    const riwayatLatihan = await fetchAPI('tb_riwayat_latihan') || [];
    const riwayatAssessment = await fetchAPI('tb_riwayat_assessment') || [];
    const dataLatihan = await fetchAPI('tb_master_latihan') || [];
    const dataAssessment = await fetchAPI('tb_master_assessment') || [];
    
    let semuaRiwayat = [];

    // Format Latihan
    riwayatLatihan.filter(r => r.user_id === targetUserId).forEach(r => {
        const latInfo = dataLatihan.find(l => l.id_latihan === r.id_latihan);
        let statusDisplay = 'Selesai ✅';
        if (r.foto && r.foto.trim() !== '') {
            window.riwayatFotoMap = window.riwayatFotoMap || {};
            window.riwayatFotoMap[r.id_riwayat_lat] = r.foto;
        }
        semuaRiwayat.push({
            tanggal: r.tanggal,
            jenis: 'Latihan',
            id: r.id_riwayat_lat,
            nama: latInfo ? latInfo.nama : 'Tidak Dikenal',
            status: 'Selesai ✅',
            status_clean: 'Selesai',
            catatan_pelatih: '-', // Latihan dilakukan sendiri tanpa pelatih // catatan_pelatih tidak ada
            timestamp: new Date(r.tanggal).getTime()
        });
    });

    // Format Asesmen
    riwayatAssessment.filter(r => r.user_id === targetUserId).forEach(r => {
        const assInfo = dataAssessment.find(a => a.id_assessment === r.id_assessment);
        let skorStrArr = [];
        if(r.hasil_metrik) {
            let parsedMetrik = r.hasil_metrik;
            if (typeof parsedMetrik === 'string') {
                try { parsedMetrik = JSON.parse(parsedMetrik); } catch(e){}
            }
            for(const [namaMetrik, hasil] of Object.entries(parsedMetrik)) {
                skorStrArr.push(`${namaMetrik}: ${hasil.skor_1_10}`);
            }
        }
        
        semuaRiwayat.push({
            tanggal: r.tanggal,
            jenis: 'Assesment',
            id: r.id_riwayat_ass,
            nama: assInfo ? assInfo.nama : 'Tidak Dikenal',
            status: skorStrArr.join('<br>'), 
            status_clean: skorStrArr.join(', '), 
            catatan_pelatih: r.catatan_pelatih || '-', // Tarik nama pelatih, default strip
            timestamp: new Date(r.tanggal).getTime()
        });
    });

    semuaRiwayat.sort((a, b) => b.timestamp - a.timestamp);

    // 4. Render ke Tabel HTML
    // 4. Render ke Tabel HTML (DENGAN DATATABLES)
    const tableId = '#table-athlete-history';
    
    // Hancurkan instansi DataTables lama jika ada (Wajib untuk arsitektur SPA)
    if ($.fn.DataTable.isDataTable(tableId)) {
        $(tableId).DataTable().destroy();
    }

    const tbody = document.getElementById('tbody-athlete-history');
    tbody.innerHTML = '';
    
    if (semuaRiwayat.length > 0) {
        semuaRiwayat.forEach((item,index) => {
            //console.log(item);
            const badgeColor = item.jenis === 'Assesment' ? '#1E56A0' : '#4CAF50';
            tbody.innerHTML += `
                <tr>
                    <td>${(index+1)}</td>
                    <td data-sort="${item.timestamp}" style="white-space:nowrap; font-size: 0.85rem;">
                        ${dayjs(item.tanggal).format('DD MMM YYYY<br>HH:mm')}
                    </td>
                    <td>
                        <span style="background:${badgeColor}; color:white; padding:2px 6px; border-radius:4px; font-size:0.7rem;">${item.jenis}</span>
                        <br><strong>${item.nama}</strong>
                    </td>
                    <td style="font-size: 0.85rem;">${item.status}</td>
                    <td style="font-size: 0.85rem; text-align: center;">
                        ${item.catatan_pelatih === "-" && item.jenis !== 'Assesment' ? `<button class="tombol-lihat" onclick="bukaFoto('${item.id}')">Lihat Foto</button>` : item.catatan_pelatih}
                    </td>
                </tr>
            `;
        });
    }

    // Inisialisasi Ulang DataTables dengan konfigurasi khusus Mobile
    $(tableId).DataTable({
        pageLength: 10,             // Batasi 10 baris per halaman
        scrollX: true,              // Izinkan scroll horizontal agar tabel tidak melebar keluar layar HP
        order: [[0, "desc"]],       // Urutkan kolom pertama (Tanggal) dari yang terbaru secara default
        bLengthChange: false,       // Sembunyikan opsi "Show [10] entries" untuk menghemat ruang di layar kecil
        language: {
            search: "Cari Data:",
            emptyTable: "Belum ada riwayat aktivitas.",
            info: "Menampilkan _START_ - _END_ dari _TOTAL_ riwayat",
            infoEmpty: "Tidak ada data riwayat",
            zeroRecords: "Pencarian tidak menemukan hasil",
            paginate: {
                previous: "«",
                next: "»"
            }
        }
    });

    // 5. Render Grafik (Memanggil fungsi yang sudah dilengkapi di bawah)
    await renderProgressCharts(targetUserId, isCoachView);

    // 6. CUSTOM EXPORT EXCEL
    document.getElementById('btn-export-athlete').onclick = () => {
        const ws_data = [];
        
        ws_data.push([`Capaian Latihan dan Asesmen Atlet - ${atletData.nama}`]);
        const pengekspor = isCoachView ? `Diekspor oleh Pelatih: ${session.nama}` : `Diekspor mandiri oleh: ${atletData.nama}`;
        ws_data.push([pengekspor]);
        ws_data.push([]);
        
        // Header dengan Kolom Pelatih
        ws_data.push(["Nomor","Tanggal Waktu", "Kategori Aktivitas", "Detail Kegiatan", "Pencapaian / Nilai" /*, "Pelatih Penilai"*/]);
        
        semuaRiwayat.forEach((item,index) => {
            const tglBersih = dayjs(item.tanggal).format('DD MMM YYYY HH:mm');
            ws_data.push([(index+1),tglBersih, item.jenis, item.nama, item.status_clean /*,item.nama_pelatih*/]);
        });

        const ws = XLSX.utils.aoa_to_sheet(ws_data);
        ws['!merges'] = [
            { s: { r: 0, c: 0 }, e: { r: 0, c: 4 } }, // Merge A1:E1 (Karena nambah 1 kolom)
            { s: { r: 1, c: 0 }, e: { r: 1, c: 4 } }  // Merge A2:E2
        ];

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Riwayat Progress");
        const timestamp = dayjs().format('YYYYMMDD_HHmmss');
        XLSX.writeFile(wb, `Capaian_Atlet_${atletData.nama.replace(/\s+/g, '_')}_${timestamp}.xlsx`);
    };
}

function setChartEmptyState(canvasEl, isEmpty, message = 'Atlet belum melakukan asesmen') {
    if (!canvasEl || !canvasEl.parentElement) return;

    const emptyId = `${canvasEl.id}-empty-msg`;
    let emptyEl = document.getElementById(emptyId);

    if (isEmpty) {
        canvasEl.style.display = 'none';
        if (!emptyEl) {
            emptyEl = document.createElement('p');
            emptyEl.id = emptyId;
            emptyEl.style.textAlign = 'center';
            emptyEl.style.color = '#64748B';
            emptyEl.style.padding = '24px 12px';
            emptyEl.style.margin = '0';
            emptyEl.style.fontSize = '0.9rem';
            emptyEl.style.fontStyle = 'italic';
            canvasEl.parentElement.appendChild(emptyEl);
        }
        emptyEl.textContent = message;
        emptyEl.style.display = 'block';
    } else {
        canvasEl.style.display = 'block';
        if (emptyEl) emptyEl.style.display = 'none';
    }
}

// Fungsi asisten untuk merender ulang chart Line (dan Radar jika pelatih) di halaman detail ini
// Fungsi asisten untuk merender ulang chart Line & Radar di halaman rincian progress
async function renderProgressCharts(targetUserId, isCoachView) {
    const ctxLine = document.getElementById('chart-athlete-progress');
    const ctxRadar = document.getElementById('chart-progress-radar');
    
    if(chartProgressLine) chartProgressLine.destroy();
    if(chartProgressRadar) chartProgressRadar.destroy();

    const riwayat = await fetchAPI('tb_riwayat_assessment') || [];
    const masterAss = await fetchAPI('tb_master_assessment') || [];
    const riwayatTarget = targetUserId ? riwayat.filter(r => r.user_id === targetUserId) : [];

    // Jika kosong, sembunyikan canvas dan tampilkan keterangan
    if (riwayatTarget.length === 0) {
        setChartEmptyState(ctxLine, true, 'Atlet belum melakukan asesmen');
        if (isCoachView) {
            setChartEmptyState(ctxRadar, true, 'Atlet belum melakukan asesmen');
        }
        return;
    }

    setChartEmptyState(ctxLine, false);
    if (isCoachView) {
        setChartEmptyState(ctxRadar, false);
    }

    // ===============================================
    // RENDER RADAR CHART (Hanya Muncul jika CoachView)
    // ===============================================
    if (isCoachView && ctxRadar) {
        const radarLabels = [];
        const radarData = [];

        masterAss.forEach(ass => {
            radarLabels.push(ass.nama.replace(' Assessment', ''));
            const tesKategoriIni = riwayatTarget.filter(r => r.id_assessment === ass.id_assessment);
            
            if (tesKategoriIni.length > 0) {
                tesKategoriIni.sort((a, b) => new Date(b.tanggal) - new Date(a.tanggal));
                let m = tesKategoriIni[0].hasil_metrik || {};
                if (typeof m === 'string') { try { m = JSON.parse(m); } catch(e){} }
                const sAkurasi = m["Akurasi"] ? m["Akurasi"].skor_1_10 : 0;
                const sKonsistensi = m["Konsistensi"] ? m["Konsistensi"].skor_1_10 : 0;
                radarData.push((sAkurasi + sKonsistensi) / 2);
            } else {
                radarData.push(0); 
            }
        });

        chartProgressRadar = new Chart(ctxRadar.getContext('2d'), {
            type: 'radar',
            data: {
                labels: radarLabels,
                datasets: [{
                    label: 'Skor Penguasaan Terkini',
                    data: radarData,
                    backgroundColor: 'rgba(76, 175, 80, 0.3)',
                    borderColor: '#4CAF50',
                    pointBackgroundColor: '#1E56A0',
                    borderWidth: 2
                }]
            },
            options: {
                responsive: true,
                scales: { r: { suggestedMin: 0, suggestedMax: 10, ticks: { stepSize: 2 } } },
                plugins: { legend: { display: false } } 
            }
        });
    }

    // ===============================================
    // RENDER LINE CHART (Historis)
    // ===============================================
    if (ctxLine) {
        const rawDates = riwayatTarget.map(r => dayjs(r.tanggal).format('DD MMM'));
        const uniqueDates = [...new Set(rawDates)].sort((a, b) => dayjs(a, 'DD MMM').valueOf() - dayjs(b, 'DD MMM').valueOf());
        const lineColors = ['#1E56A0', '#4CAF50', '#F44336', '#FF9800', '#9C27B0'];

        const datasetsConfig = masterAss.map((ass, index) => {
            const dataPoints = uniqueDates.map(tglLabel => {
                const rekamJejak = riwayatTarget.filter(r => 
                    dayjs(r.tanggal).format('DD MMM') === tglLabel && r.id_assessment === ass.id_assessment
                );

                if (rekamJejak.length > 0) {
                    let totalGabungan = 0;
                    rekamJejak.forEach(rec => {
                        let m = rec.hasil_metrik || {};
                        if (typeof m === 'string') { try { m = JSON.parse(m); } catch(e){} }
                        const sAkurasi = m["Akurasi"] ? m["Akurasi"].skor_1_10 : 0;
                        const sKonsistensi = m["Konsistensi"] ? m["Konsistensi"].skor_1_10 : 0;
                        totalGabungan += (sAkurasi + sKonsistensi) / 2;
                    });
                    return (totalGabungan / rekamJejak.length).toFixed(1);
                } else {
                    return null;
                }
            });

            return {
                label: ass.nama.replace(' Assessment', ''),
                data: dataPoints,
                borderColor: lineColors[index % lineColors.length],
                backgroundColor: lineColors[index % lineColors.length] + '33',
                borderWidth: 2, tension: 0.4, spanGaps: true, pointRadius: 3
            };
        });

        chartProgressLine = new Chart(ctxLine.getContext('2d'), {
            type: 'line',
            data: { labels: uniqueDates, datasets: datasetsConfig },
            options: {
                responsive: true,
                interaction: { mode: 'index', intersect: false },
                plugins: { legend: { position: 'top', labels: { boxWidth: 8, font: { size: 10 } } } },
                scales: { y: { beginAtZero: true, max: 10 } }
            }
        });
    }
}

/* ==========================================================================
   2. SISTEM AUTENTIKASI (LOGIN, LOGOUT, RESET)
   ========================================================================== */
   function initAuth() {
    const formLogin = document.getElementById('login-form');
    const btnRegisterOpen = document.getElementById('btn-register'); // Tombol "Daftar Atlet Baru >"
    const btnCoachLoginBypass = document.getElementById('btn-login-pelatih'); // Tombol bypass lama
    const btnLogout = document.getElementById('btn-logout');
    const btnForgot = document.getElementById('btn-forgot-password');

    // Elemen DOM komponen Modal Registrasi Baru
    const modalReg = document.getElementById('modal-register');
    const btnCloseModal = document.getElementById('btn-close-modal');
    const tabButtons = document.querySelectorAll('.tab-btn');
    const formRegAtlet = document.getElementById('form-reg-atlet');
    const formRegPelatih = document.getElementById('form-reg-pelatih');

    // ==========================================================================
    // ALUR LOGIKA OTENTIKASI LOGIN (SINKRON DATA TB_USERS)
    // ==========================================================================
    formLogin.addEventListener('submit', async (e) => {
        e.preventDefault();
        const userIn = document.getElementById('login-username').value.trim();
        const passIn = document.getElementById('login-password').value;
        
        // Ambil data database lokal pengguna keseluruhan dari API
        const usersDB = await fetchAPI('tb_users') || [];
        
        // Cari akun berdasarkan Username ATAU Email yang cocok dengan Password
        const userDitemukan = usersDB.find(u => 
            (u.username === userIn || u.email === userIn) && u.password === passIn
            );
        
        if (userDitemukan) {
            currentRole = userDitemukan.role;
            
            // Simpan informasi user aktif ke session memori
            
            sessionStorage.setItem('app_session', JSON.stringify({
            
                id_user: userDitemukan.id_user,
                role: userDitemukan.role,
                nama: userDitemukan.nama
            
            }));

            if (userDitemukan.role === 'atlet') {
                // Konfigurasi visual dashboard atlet, gunakan ID sesi dinamis
                navigateTo('view-athlete-home');
                setupAthleteMenu();
            } else if (userDitemukan.role === 'pelatih') {
                navigateTo('view-coach-home');
                setupCoachMenu();
            }
            showToast('✅ Login Berhasil!', 'success');
        } else {
            showToast('⚠️ Login Gagal! Username/Email atau Password Anda salah.', 'error');
        }
    });

    // Ubah fungsi tombol bypass pelatih lama agar memberikan edukasi login terpadu
    if(btnCoachLoginBypass) {
        btnCoachLoginBypass.onclick = () => {
            showToast("ℹ️ Akses langsung pelatih dinonaktifkan. Silakan login menggunakan akun pelatih resmi:\n\nUsername: coach_budi\nPassword: admin\n\nAtau buat akun pelatih baru melalui menu daftar.", "error");
        };
    }

    // ==========================================================================
    // ALUR LOGIKA MANAJEMEN MODAL DAN TAB REGISTRASI
    // ==========================================================================
    
    // Buka Modal
    btnRegisterOpen.addEventListener('click', () => {
        modalReg.style.display = 'block';
    });

    // Tutup Modal via Tombol Silang
    btnCloseModal.addEventListener('click', () => {
        modalReg.style.display = 'none';
    });

    // Pindah Tab di Dalam Modal Registrasi
    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            tabButtons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            const targetRole = btn.getAttribute('data-role');
            if(targetRole === 'atlet') {
                formRegAtlet.classList.add('active');
                formRegPelatih.classList.remove('active');
            } else {
                formRegPelatih.classList.add('active');
                formRegAtlet.classList.remove('active');
            }
        });
    });

    // PROSES SUBMIT REGISTRASI ATLET
    formRegAtlet.addEventListener('submit', async (e) => {
        e.preventDefault();
        const usersDB = await fetchAPI('tb_users') || [];
        
        const username = document.getElementById('reg-atl-username').value.trim();
        const email = document.getElementById('reg-atl-email').value.trim();

        // Validasi Duplikasi Akun
        if (usersDB.some(u => u.username === username || u.email === email)) {
            showToast("⚠️ Gagal! Username atau Email sudah terdaftar di sistem.", 'error');
            return;
        }

        const newUser = {
            id_user: "ATL-" + Date.now(),
            role: "atlet",
            username: username,
            email: email,
            password: document.getElementById('reg-atl-password').value,
            nama: document.getElementById('reg-atl-nama').value,
            usia: parseInt(document.getElementById('reg-atl-usia').value),
            tinggi_cm: parseInt(document.getElementById('reg-atl-tinggi').value),
            lamaLatihan_bulan: 0,
            level: "Beginner 1", // Level default awal
            kelemahanUtama: "Belum Diidentifikasi",
            waktu_pendaftaran: dayjs().format('YYYY-MM-DD HH:mm:ss') // Format SQL Timestamp
        };

        await fetchAPI('tb_users', 'POST', newUser);
        showToast("🎉 Registrasi Atlet Berhasil! Silakan masuk menggunakan akun baru Anda.", 'success');
        formRegAtlet.reset();
        modalReg.style.display = 'none';
        keatas();
    });

    // PROSES SUBMIT REGISTRASI PELATIH
    formRegPelatih.addEventListener('submit', async (e) => {
        e.preventDefault();
        const usersDB = await fetchAPI('tb_users') || [];
        
        const username = document.getElementById('reg-plt-username').value.trim();
        const email = document.getElementById('reg-plt-email').value.trim();

        if (usersDB.some(u => u.username === username || u.email === email)) {
            showToast("⚠️ Gagal! Username atau Email pelatih sudah terdaftar.", 'error');
            return;
        }

        const newUser = {
            id_user: "PLT-" + Date.now(),
            role: "pelatih",
            username: username,
            email: email,
            password: document.getElementById('reg-plt-password').value,
            nama: document.getElementById('reg-plt-nama').value,
            usia: null, tinggi_cm: null, lamaLatihan_bulan: null, level: null, kelemahanUtama: null, // Default
            spesialisasi: document.getElementById('reg-plt-spesialisasi').value,
            waktu_pendaftaran: dayjs().format('YYYY-MM-DD HH:mm:ss')
        };

        await fetchAPI('tb_users', 'POST', newUser);
        showToast("🎉 Registrasi Pelatih Berhasil! Silakan gunakan akun Anda untuk masuk.", 'success');

        formRegPelatih.reset();
        modalReg.style.display = 'none';
        keatas();
    });

    // ==========================================================================
    // LOGOUT & FORGOT PASSWORD LOGIC
    // ==========================================================================
    btnLogout.addEventListener('click', (e) => {
        e.preventDefault();
        currentRole = null;
        sessionStorage.setItem('app_session', JSON.stringify(null));
        
        document.getElementById('login-username').value = '';
        document.getElementById('login-password').value = '';
        navigateTo('view-login');
        document.getElementById('dropdown-menu').classList.remove('show');
    });

    btnForgot.addEventListener('click', () => {
        const rootPass = prompt('Masukkan password master reset sistem:');
        if (rootPass === 'root') {
            sessionStorage.clear();
            showToast('Sesi berhasil dibersihkan.', 'success');
            setTimeout(() => window.location.reload(), 1500);
        } else if (rootPass !== null) {
            showToast('Sandi salah!', 'error');
        }
    });
}

function setupAthleteMenu() {
    // Tampilkan semua menu atlet
    document.querySelectorAll('.menu-atlet').forEach(link => {
        link.style.display = 'block';
    });
    // Sembunyikan semua menu pelatih
    document.querySelectorAll('.menu-pelatih').forEach(link => {
        link.style.display = 'none';
    });
}

function setupCoachMenu() {
    // Tampilkan semua menu pelatih
    document.querySelectorAll('.menu-pelatih').forEach(link => {
        link.style.display = 'block';
    });
    // Sembunyikan semua menu atlet
    document.querySelectorAll('.menu-atlet').forEach(link => {
        link.style.display = 'none';
    });
}


/* ==========================================================================
   3. FITUR ATLET (HOME, LATIHAN, ASSESMENT)
   ========================================================================== */
  // --- FUNGSI BERANDA ATLET ---
  async function renderAthleteHome() {
    const session = JSON.parse(sessionStorage.getItem('app_session'));
    if (!session) return;

    // Ambil data user spesifik dari tb_users
    const usersDB = await fetchAPI('tb_users') || [];
    const akun = usersDB.find(u => u.id_user === session.id_user);

    document.getElementById('welcome-name').textContent = `Selamat datang, ${akun.nama}!`;
    document.getElementById('welcome-level').textContent = akun.level;
    
    const riwayatLatihan = await fetchAPI('tb_riwayat_latihan') || [];
    const dataLatihan = await fetchAPI('tb_master_latihan') || [];
    const hariIni = dayjs().format('YYYY-MM-DD');

    // Filter latihan hari ini HANYA untuk atlet yang sedang login
    const latihanHariIni = riwayatLatihan.filter(r => 
        r.user_id === session.id_user && r.tanggal.startsWith(hariIni)
        );
    
    const containerSummary = document.getElementById('today-drill-summary');

// ... kode bagian atas renderAthleteHome tetap sama ...

    if (latihanHariIni.length === 0) {
        containerSummary.innerHTML = '<p class="text-danger">Belum ada latihan yang diselesaikan hari ini.</p>';
    } else {
        containerSummary.innerHTML = `
        <p>✅ Hebat! Anda telah menyelesaikan <strong>${latihanHariIni.length}</strong> sesi latihan hari ini dari total ${dataLatihan.length} program yang tersedia.</p>
        `;
    }

    // GANTI BARIS INI:
    // renderChart('chart-athlete-home', 'Progress Teknik Mingguan');
    await renderAthleteHomeChart(); // Memanggil fungsi grafik baru yang spesifik

}

// --- FUNGSI GRAFIK BERANDA ATLET (5 GARIS) ---
async function renderAthleteHomeChart() {
    const ctxElem = document.getElementById('chart-athlete-home');
    if(!ctxElem) return;

    if(chartMingguan) chartMingguan.destroy();

    const session = JSON.parse(sessionStorage.getItem('app_session'));
    const riwayat = await fetchAPI('tb_riwayat_assessment') || [];
    const masterAss = await fetchAPI('tb_master_assessment') || [];
    
    // Tarik hanya data asesmen milik atlet ini
    const riwayatTarget = riwayat.filter(r => r.user_id === session.id_user);

    if (riwayatTarget.length === 0) {
        chartMingguan = new Chart(ctxElem.getContext('2d'), {
            type: 'line', data: { labels: ['Belum Ada Data'], datasets: [] },
            options: { responsive: true, scales: { y: { beginAtZero: true, max: 10 } } }
        });
        return;
    }

    // 1. Ambil tanggal unik (Gunakan YYYY-MM-DD agar sorting tidak bug/error)
    const rawDates = riwayatTarget.map(r => dayjs(r.tanggal).format('YYYY-MM-DD'));
    const uniqueDates = [...new Set(rawDates)].sort((a, b) => dayjs(a).valueOf() - dayjs(b).valueOf());
    
    // Format label sumbu X agar rapi di layar HP (DD MMM)
    const displayLabels = uniqueDates.map(d => dayjs(d).format('DD MMM'));

    const lineColors = ['#1E56A0', '#4CAF50', '#F44336', '#FF9800', '#9C27B0'];

    // 2. Susun data untuk 5 kategori
    const datasetsConfig = masterAss.map((ass, index) => {
        const dataPoints = uniqueDates.map(tglLabel => {
            const rekamJejak = riwayatTarget.filter(r => 
                dayjs(r.tanggal).format('YYYY-MM-DD') === tglLabel && r.id_assessment === ass.id_assessment
            );

            // Jika hari itu ada tes (termasuk tes berulang untuk debugging), ambil rata-ratanya
            if (rekamJejak.length > 0) {
                let totalGabungan = 0;
                rekamJejak.forEach(rec => {
                    let m = rec.hasil_metrik || {};
                    if (typeof m === 'string') { try { m = JSON.parse(m); } catch(e){} }
                    const sAkurasi = m["Akurasi"] ? m["Akurasi"].skor_1_10 : 0;
                    const sKonsistensi = m["Konsistensi"] ? m["Konsistensi"].skor_1_10 : 0;
                    totalGabungan += (sAkurasi + sKonsistensi) / 2;
                });
                return (totalGabungan / rekamJejak.length).toFixed(1);
            } else {
                return null; // Putus garis jika kosong di hari tersebut
            }
        });

        return {
            label: ass.nama.replace(' Assessment', ''),
            data: dataPoints,
            borderColor: lineColors[index % lineColors.length],
            backgroundColor: lineColors[index % lineColors.length] + '33',
            borderWidth: 2, tension: 0.4, spanGaps: true, pointRadius: 3
        };
    });

    // 3. Eksekusi Render
    chartMingguan = new Chart(ctxElem.getContext('2d'), {
        type: 'line',
        data: { labels: displayLabels, datasets: datasetsConfig },
        options: {
            responsive: true,
            interaction: { mode: 'index', intersect: false },
            plugins: { legend: { position: 'top', labels: { boxWidth: 8, font: { size: 10 } } } },
            scales: { y: { beginAtZero: true, max: 10 } }
        }
    });
}

// --- FUNGSI RIWAYAT & PROGRESS ATLET ---
async function renderAthleteProgress() {
    const session = JSON.parse(sessionStorage.getItem('app_session'));
    if (!session) return;

    const riwayatLatihan = await fetchAPI('tb_riwayat_latihan') || [];
    const riwayatAssessment = await fetchAPI('tb_riwayat_assessment') || [];
    const dataLatihan = await fetchAPI('tb_master_latihan') || [];
    const dataAssessment = await fetchAPI('tb_master_assessment') || [];

    const tbody = document.getElementById('tbody-athlete-history');
    tbody.innerHTML = '';

    let semuaRiwayat = [];

    // 1. Ambil & Format Data Latihan (Filter by user_id)
    riwayatLatihan.filter(r => r.user_id === session.id_user).forEach(r => {
        const latInfo = dataLatihan.find(l => l.id_latihan === r.id_latihan);
        let statusDisplay = 'Selesai ✅';
        if (r.foto && r.foto.trim() !== '') {
            window.riwayatFotoMap = window.riwayatFotoMap || {};
            window.riwayatFotoMap[r.id_riwayat_lat] = r.foto;
            statusDisplay += `<br><button type="button" class="btn-text" style="color:var(--primary-blue); font-size:0.8rem; padding:2px 0; text-align:left; cursor:pointer;" onclick="openFotoBuktiModalById('${r.id_riwayat_lat}')"><i class="fas fa-image"></i> Lihat Foto</button>`;
        }
        semuaRiwayat.push({
            tanggal: r.tanggal,
            jenis: 'Latihan',
            nama: latInfo ? latInfo.nama : 'Tidak Dikenal',
            status: statusDisplay,
            timestamp: new Date(r.tanggal).getTime()
        });
    });

    // 2. Ambil & Format Data Assesment (Filter by user_id)
    riwayatAssessment.filter(r => r.user_id === session.id_user).forEach(r => {
        const assInfo = dataAssessment.find(a => a.id_assessment === r.id_assessment);
        
        // Ekstrak struktur hasil_metrik baru (Nilai Aktual & Skor 1-10)
        let skorStrArr = [];
        let parsedMetrik = r.hasil_metrik || {};
        if (typeof parsedMetrik === 'string') { try { parsedMetrik = JSON.parse(parsedMetrik); } catch(e){} }
        for(const [namaMetrik, hasil] of Object.entries(parsedMetrik)) {
            skorStrArr.push(`${namaMetrik}: ${hasil.skor_1_10}`); // Note: DB format removed nilai_aktual earlier
        }
        const skorStr = skorStrArr.join('<br>');
        
        semuaRiwayat.push({
            tanggal: r.tanggal,
            jenis: 'Assesment',
            nama: assInfo ? assInfo.nama : 'Tidak Dikenal',
            status: skorStr,
            timestamp: new Date(r.tanggal).getTime()
        });
    });

    // Urutkan dari yang terbaru ke terlama
    semuaRiwayat.sort((a, b) => b.timestamp - a.timestamp);

    if (semuaRiwayat.length === 0) {
        tbody.innerHTML = '<tr><td colspan="3" style="text-align:center;">Belum ada riwayat aktivitas.</td></tr>';
    } else {
        semuaRiwayat.forEach(item => {
            const badgeColor = item.jenis === 'Assesment' ? '#1E56A0' : '#4CAF50';
            tbody.innerHTML += `
            <tr>
            <td style="white-space:nowrap; font-size: 0.85rem;">${dayjs(item.tanggal).format('DD MMM YYYY HH:mm')}</td>
            <td>
            <span style="background:${badgeColor}; color:white; padding:2px 6px; border-radius:4px; font-size:0.7rem;">${item.jenis}</span>
            <br><strong>${item.nama}</strong>
            </td>
            <td style="font-size: 0.85rem;">${item.status}</td>
            </tr>
            `;
        });
    }

    await renderChart('chart-athlete-progress', 'Grafik Perkembangan Keseluruhan');
}
// ==========================================================================
// MANAJEMEN DAFTAR LATIHAN (KHUSUS PELATIH)
// ==========================================================================
async function renderCoachTrainingList() {
    const tbody = document.getElementById('tbody-coach-training-list');
    if (!tbody) return;

    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:15px; color:#666;">Memuat data...</td></tr>';
    
    const dataLatihan = await fetchAPI('tb_master_latihan') || [];
    tbody.innerHTML = '';

    if (dataLatihan.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px; color:#888;">Belum ada program latihan. Klik tombol "+ Tambah" di atas untuk menambahkan.</td></tr>';
    } else {
        dataLatihan.forEach((lat, index) => {
            const tr = document.createElement('tr');
            tr.style.borderBottom = '1px solid #EAEAEA';
            tr.innerHTML = `
                <td style="padding:10px; text-align:center; font-weight:bold;">${index + 1}</td>
                <td style="padding:10px;"><span class="badge" style="background:#E8EEF2; color:var(--primary-blue); font-weight:600; padding:4px 8px; border-radius:4px;">${lat.kategori}</span></td>
                <td style="padding:10px; font-weight:500;">${lat.nama}</td>
                <td style="padding:10px; text-align:center;">
                    <button class="btn-delete-latihan" data-id="${lat.id_latihan}" style="background-color:#e74c3c; color:white; border:none; padding:6px 12px; border-radius:6px; font-size:0.85rem; cursor:pointer; display:inline-flex; align-items:center; gap:5px;">
                        <i class="fas fa-trash"></i> Hapus
                    </button>
                </td>
            `;
            tbody.appendChild(tr);
        });
    }

    // Pasang event listener untuk tombol hapus
    tbody.querySelectorAll('.btn-delete-latihan').forEach(btn => {
        btn.onclick = async () => {
            const id = btn.getAttribute('data-id');
            if (confirm('Apakah Anda yakin ingin menghapus program latihan ini?')) {
                await fetchAPI(`tb_master_latihan/${id}`, 'DELETE');
                showToast('🗑️ Program latihan berhasil dihapus!', 'success');
                await renderCoachTrainingList();
            }
        };
    });

    // Inisialisasi event modal tambah latihan
    setupAddTrainingModal();
}

function setupAddTrainingModal() {
    const modal = document.getElementById('modal-add-latihan');
    const btnOpen = document.getElementById('btn-open-modal-add-latihan');
    const btnClose = document.getElementById('btn-close-modal-add-latihan');
    const btnCancel = document.getElementById('btn-cancel-add-latihan');
    const form = document.getElementById('form-add-latihan');

    if (!btnOpen || !modal) return;

    btnOpen.onclick = () => {
        if (form) form.reset();
        modal.style.display = 'block';
    };

    const closeModal = () => {
        modal.style.display = 'none';
        if (form) form.reset();
    };

    if (btnClose) btnClose.onclick = closeModal;
    if (btnCancel) btnCancel.onclick = closeModal;

    if (form && !form.dataset.listenerAttached) {
        form.dataset.listenerAttached = 'true';
        form.onsubmit = async (e) => {
            e.preventDefault();
            const kategori = document.getElementById('input-kategori-latihan').value.trim();
            const nama = document.getElementById('input-nama-latihan').value.trim();

            if (!kategori || !nama) {
                showToast('⚠️ Kategori dan Nama Latihan wajib diisi.', 'error');
                return;
            }

            const newLat = {
                id_latihan: 'LAT-' + Date.now(),
                kategori: kategori,
                nama: nama
            };

            await fetchAPI('tb_master_latihan', 'POST', newLat);
            showToast('🎉 Program latihan berhasil ditambahkan!', 'success');
            closeModal();
            await renderCoachTrainingList();
        };
    }
}

// ==========================================================================
// FUNGSI KOMPRESI & UNGGAH FOTO BUKTI LATIHAN (CANVAS)
// ==========================================================================
let currentTrainingFotoBase64 = "";

function compressImage(file, maxWidth = 900, quality = 0.65) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = (event) => {
            const img = new Image();
            img.src = event.target.result;
            img.onload = () => {
                let width = img.width;
                let height = img.height;

                // Skala proporsional agar tidak gepeng
                if (width > maxWidth) {
                    height = Math.round((height * maxWidth) / width);
                    width = maxWidth;
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;

                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);

                // Ekspor ke Base64 format JPEG terkompresi
                const compressedBase64 = canvas.toDataURL('image/jpeg', quality);
                resolve(compressedBase64);
            };
            img.onerror = (err) => reject(err);
        };
        reader.onerror = (err) => reject(err);
    });
}

// Modal helper untuk menampilkan bukti foto latihan
window.riwayatFotoMap = window.riwayatFotoMap || {};

window.openFotoBuktiModalById = function(id) {
    const modal = document.getElementById('modal-view-foto');
    const img = document.getElementById('img-modal-view-target');
    const btnClose = document.getElementById('btn-close-view-foto');
    if (modal && img && window.riwayatFotoMap && window.riwayatFotoMap[id]) {
        img.src = window.riwayatFotoMap[id];
        modal.style.display = 'block';
        if (btnClose) {
            btnClose.onclick = () => { modal.style.display = 'none'; };
        }
    }
};

window.addEventListener('click', (e) => {
    const modal = document.getElementById('modal-view-foto');
    if (e.target === modal) {
        modal.style.display = 'none';
    }
});

function setupTrainingPhotoUpload() {
    const btnChoose = document.getElementById('btn-choose-foto-latihan');
    const inputFoto = document.getElementById('input-foto-latihan');
    const previewBox = document.getElementById('foto-latihan-preview-box');
    const imgPreview = document.getElementById('img-preview-latihan');
    const btnRemove = document.getElementById('btn-remove-foto-latihan');
    const infoText = document.getElementById('foto-latihan-info');
    const sizeBadge = document.getElementById('foto-latihan-size-badge');

    if (!btnChoose || !inputFoto) return;

    btnChoose.onclick = () => {
        inputFoto.click();
    };

    if (!inputFoto.dataset.listenerAttached) {
        inputFoto.dataset.listenerAttached = 'true';
        inputFoto.onchange = async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            showLoader();
            try {
                const base64Compressed = await compressImage(file);
                currentTrainingFotoBase64 = base64Compressed;

                if (imgPreview) imgPreview.src = base64Compressed;
                if (previewBox) previewBox.style.display = 'block';

                const approxSizeKB = Math.round((base64Compressed.length * (3 / 4)) / 1024);
                if (sizeBadge) sizeBadge.textContent = `✓ Foto berhasil dikompresi (~${approxSizeKB} KB)`;
                if (infoText) infoText.textContent = file.name;
            } catch (err) {
                console.error('Gagal kompresi foto:', err);
                showToast('⚠️ Gagal memproses foto. Silakan coba lagi.', 'error');
            } finally {
                hideLoader();
            }
        };
    }

    if (btnRemove) {
        btnRemove.onclick = () => {
            currentTrainingFotoBase64 = "";
            inputFoto.value = "";
            if (previewBox) previewBox.style.display = 'none';
            if (infoText) infoText.textContent = "Belum ada foto";
            if (sizeBadge) sizeBadge.textContent = "";
        };
    }
}

// --- FUNGSI DAFTAR LATIHAN ---
async function renderTrainingList() {
    const dataLatihan = await fetchAPI('tb_master_latihan') || [];
    const container = document.getElementById('training-checklist-container');
    container.innerHTML = ''; 
    
    dataLatihan.forEach(lat => {
        container.innerHTML += `
        <div class="form-group" style="display:flex; align-items:center; gap:10px; background:#FAFAFA; padding:10px; border-radius:8px; margin-bottom:10px;">
        <input type="checkbox" id="lat-${lat.id_latihan}" value="${lat.id_latihan}" class="check-latihan" style="width:20px; height:20px; cursor:pointer;">
        <label for="lat-${lat.id_latihan}" style="margin:0; cursor:pointer;"><strong>${lat.kategori}:</strong> ${lat.nama}</label>
        </div>
        `;
    });

    // Inisialisasi logika upload foto latihan
    setupTrainingPhotoUpload();

    const btnFinish = document.getElementById('btn-finish-training');
    btnFinish.onclick = async () => {
        const session = JSON.parse(sessionStorage.getItem('app_session'));
        
        let checkedCount = 0;
        const promises = [];
        document.querySelectorAll('.check-latihan:checked').forEach(cb => {
            const newRiwayat = { 
                id_riwayat_lat: 'RLAT-' + Date.now() + Math.floor(Math.random()*100), 
                user_id: session.id_user,
                tanggal: dayjs().format('YYYY-MM-DD HH:mm:ss'), 
                id_latihan: cb.value, 
                status_selesai: true,
                foto: currentTrainingFotoBase64 || ""
            };
            promises.push(fetchAPI('tb_riwayat_latihan', 'POST', newRiwayat));
            checkedCount++;
        });

        if(checkedCount > 0) {
            await Promise.all(promises);
            
            // Reset form Latihan dengan uncheck semua kotak
            document.querySelectorAll('.check-latihan:checked').forEach(cb => cb.checked = false);

            // Reset upload foto
            currentTrainingFotoBase64 = "";
            const inputFoto = document.getElementById('input-foto-latihan');
            if (inputFoto) inputFoto.value = "";
            const previewBox = document.getElementById('foto-latihan-preview-box');
            if (previewBox) previewBox.style.display = 'none';
            const infoText = document.getElementById('foto-latihan-info');
            if (infoText) infoText.textContent = "Belum ada foto";

            showToast('Latihan hari ini berhasil disimpan! ✅', 'success');
            if (session.role === 'atlet') {
                navigateTo('view-progress'); 
            }
        } else {
            showToast('⚠️ Centang minimal 1 latihan yang diselesaikan.', 'error');
        }
    };
}

// --- FUNGSI FORM ASSESMENT (Untuk Pelatih) ---
// --- VARIABEL STATE CONTROL UTK MODAL ASESMEN PELATIH ---
let selectedAthleteId = null;
let selectedAssessmentId = null;
let selectedAssessmentName = "";

async function renderAssessmentForm() {
    // 1. Ambil data master pengguna global
    const usersDB = await fetchAPI('tb_users') || [];
    const riwayatDB = await fetchAPI('tb_riwayat_assessment') || [];
    
    // Filter khusus user yang berperan sebagai atlet
    const daftarAtlet = usersDB.filter(u => u.role === 'atlet');
    const tbody = document.getElementById('tbody-assessment-atlet-list');
    
    if(!tbody) return;
    tbody.innerHTML = '';

    if (daftarAtlet.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:var(--danger); padding:20px;">Belum ada atlet yang terdaftar di dalam sistem.</td></tr>';
        return;
    }

    // Pemetaan nama ID asesmen agar tampilan rapi singkatan
    const mapNamaSingkat = {
        "ASS-01": "Forehand",
        "ASS-02": "Volley Forehand",
        "ASS-03": "Backhand",
        "ASS-04": "Volley Backhand",
        "ASS-05": "Service"
    };

    // 2. LOOPING CETAK TABEL ATLET
    daftarAtlet.forEach((atlet, index) => {
        // Ambil riwayat milik atlet ini untuk mencari data tes terbarunya
        const riwayatAtlet = riwayatDB.filter(r => r.user_id === atlet.id_user);
        let teksAsesmenTerbaru = '<span style="color:#aaa; font-style:italic;">Belum Tes</span>';

        if(riwayatAtlet.length > 0) {
            // Urutkan dari tanggal terbaru (Descending)
            riwayatAtlet.sort((a, b) => new Date(b.tanggal) - new Date(a.tanggal));
            const tesTerakhir = riwayatAtlet[0];
            const namaClean = mapNamaSingkat[tesTerakhir.id_assessment] || "Tes";
            const tglClean = dayjs(tesTerakhir.tanggal).format('DD/MM/YY');
            teksAsesmenTerbaru = `<strong>${namaClean}</strong> <span style="font-size:0.75rem; color:#666;">(${tglClean})</span>`;
        }

        const tr = document.createElement('tr');
        tr.innerHTML = `
        <td style="text-align:center; font-weight:600; color:#666;">${index + 1}</td>
        <td><strong>${atlet.nama}</strong><br><span style="font-size:0.75rem; color:var(--primary-blue); background:#E8EEF2; padding:1px 5px; border-radius:10px;">${atlet.level || 'Beginner 1'}</span></td>
        <td style="text-align:center; font-weight:600;">${atlet.lamaLatihan_bulan || 0} Bln</td>
        <td style="color:var(--danger); font-size:0.85rem; font-weight:500;">${atlet.kelemahanUtama || 'Belum Diidentifikasi'}</td>
        <td>${teksAsesmenTerbaru}</td>
        <td style="text-align:center;">
        <button class="btn-secondary btn-mulai-ass" data-id="${atlet.id_user}" style="padding:6px 10px; font-size:0.8rem; font-weight:bold; width:100%; border-radius:6px;">
        <i class="fas fa-clipboard-check"></i> Mulai Asesmen
        </button>
        </td>
        `;
        tbody.appendChild(tr);
    });

    // 3. PASANG EVENT LISTENER TOMBOL JALANKAN ASESMEN
    document.querySelectorAll('.btn-mulai-ass').forEach(btn => {
        btn.onclick = (e) => {
            const targetId = btn.getAttribute('data-id');
            const atletSelected = daftarAtlet.find(a => a.id_user === targetId);
            
            if (atletSelected) {
                selectedAthleteId = atletSelected.id_user;
                
                // Konfigurasi awal interface Modal 1
                document.getElementById('modal-ass-title-atlet').innerHTML = `<i class="fas fa-user"></i> Asesmen: <strong>${atletSelected.nama}</strong>`;
                document.getElementById('assessment-sub-menu-block').style.display = 'block';
                document.getElementById('assessment-form-block').style.display = 'none';
                document.getElementById('modal-assessment-process').style.display = 'block';
            }
        };
    });

    // Inisialisasi Kontroler Aksi di Dalam Modal (Hanya dipasang sekali)
    setupAssessmentModalActions();
}

// --- FUNGSI ASISTEN UNTUK PENGATURAN AKSI DI DALAM INTERFASE MODAL ASESMEN ---
function setupAssessmentModalActions() {
    const modal1 = document.getElementById('modal-assessment-process');
    const modal2 = document.getElementById('modal-assessment-evaluation');
    
    const blockSubMenu = document.getElementById('assessment-sub-menu-block');
    const blockForm = document.getElementById('assessment-form-block');
    
    // Tombol Tutup Modal 1
    document.getElementById('btn-close-ass-modal').onclick = () => {
        modal1.style.display = 'none';
    };

    // Tombol Pilih Sub-Kategori Pukulan
    document.querySelectorAll('.btn-sub-ass').forEach(btn => {
        btn.onclick = () => {
            selectedAssessmentId = btn.getAttribute('data-id');
            selectedAssessmentName = btn.textContent.trim();

            document.getElementById('selected-sub-title').innerHTML = `<i class="fas fa-bullseye"></i> Modul: ${selectedAssessmentName}`;
            blockSubMenu.style.display = 'none';
            blockForm.style.display = 'block';

            // Reset field input nilai form
            document.getElementById('form-input-nilai-real').reset();
        };
    });

    // Tombol Kembali dari Form ke Menu Sub-Kategori
    document.getElementById('btn-back-to-sub').onclick = () => {
        blockForm.style.display = 'none';
        blockSubMenu.style.display = 'block';
    };

    // SUBMIT FORM DATA INDIKATOR (AKURASI & KONSISTENSI)
    const formNilaiReal = document.getElementById('form-input-nilai-real');
    formNilaiReal.onsubmit = async (e) => {
        e.preventDefault();
        
        const session = JSON.parse(sessionStorage.getItem('app_session')); // Ambil sesi pelatih
        
        const newRecord = {
            id_riwayat_ass: 'RASS-' + Date.now() + Math.floor(Math.random() * 100),
            user_id: selectedAthleteId,
            //id_pelatih: session.id_user,       // <--- TAMBAHAN VALIDASI
            //nama_pelatih: session.nama,        // <--- TAMBAHAN VALIDASI
            tanggal: dayjs().format('YYYY-MM-DD HH:mm:ss'),
            id_assessment: selectedAssessmentId,
            // ... (lanjutan hasil_metrik dan catatan_pelatih seperti sebelumnya)

            hasil_metrik: {
                "Akurasi": {
                    //nilai_aktual: parseFloat(document.getElementById('ass-input-akurasi-aktual').value),
                    skor_1_10: parseInt(document.getElementById('ass-input-akurasi-skor').value)
                },
                "Konsistensi": {
                    //nilai_aktual: parseFloat(document.getElementById('ass-input-konsistensi-aktual').value),
                    skor_1_10: parseInt(document.getElementById('ass-input-konsistensi-skor').value)
                }
            },
            catatan_pelatih: document.getElementById('ass-input-catatan').value.trim() + " - " + session.nama
        };

        await fetchAPI('tb_riwayat_assessment', 'POST', newRecord);

        // Tutup Modal Proses 1, Pindah buka Modal Evaluasi Status 2
        modal1.style.display = 'none';
        
        const usersDB = await fetchAPI('tb_users') || [];
        const atletActive = usersDB.find(u => u.id_user === selectedAthleteId);

        if(atletActive) {
            document.getElementById('eval-status-nama').value = atletActive.nama;
            document.getElementById('eval-status-level').value = atletActive.level || 'Beginner 1';
            document.getElementById('eval-status-kekurangan').value = atletActive.kelemahanUtama || '';
            modal2.style.display = 'block';
        }
    };

    // SIMPAN AKHIR MODAL EVALUASI (UPDATE LEVEL & KEKURANGAN UTAMA DI TB_USERS)
    document.getElementById('btn-submit-final-evaluation').onclick = async () => {
        const usersDB = await fetchAPI('tb_users') || [];
        const atletActive = usersDB.find(u => u.id_user === selectedAthleteId); // kesalahan

        if (atletActive) {
            atletActive.level = document.getElementById('eval-status-level').value;
            atletActive.kelemahanUtama = document.getElementById('eval-status-kekurangan').value.trim() || 'Tidak Ada';

            await fetchAPI(`tb_users/${atletActive.id_user}`, 'PUT', atletActive);
            showToast('🎉 Sukses! Evaluasi berkala serta status profil kemajuan atlet berhasil diperbarui.', 'success');
            
            modal2.style.display = 'none';
            await renderAssessmentForm(); // Refresh isi tabel utama agar status terbarunya langsung muncul
        }
    };
}

/* ==========================================================================
   4. FITUR PELATIH (DASHBOARD & EXPORT EXCEL)
   ========================================================================== */
/* ==========================================================================
   FITUR PELATIH (DASHBOARD MULTIUSER & GRAFIK)
   ========================================================================== */
   async function renderCoachHome() {
    // 1. Ambil seluruh data pengguna dari tabel multiuser
    const usersDB = await fetchAPI('tb_users') || [];
    
    // 2. Filter hanya akun yang berstatus 'atlet'
    const daftarAtlet = usersDB.filter(u => u.role === 'atlet');

    const selectAtlet = document.getElementById('select-atlet');
    const infoContainer = document.getElementById('coach-atlet-info');

    // Kosongkan kontainer UI sebelum diisi ulang
    if(selectAtlet) selectAtlet.innerHTML = '';
    if(infoContainer) infoContainer.innerHTML = '';

    // Jika belum ada atlet yang mendaftar
    if (daftarAtlet.length === 0) {
        if(infoContainer) infoContainer.innerHTML = '<p class="text-danger" style="text-align:center;">Belum ada atlet terdaftar di sistem.</p>';
        renderCoachChart(null);
        return;
    }

    // 3. Masukkan daftar atlet ke dalam Dropdown
    daftarAtlet.forEach(atlet => {
        const option = document.createElement('option');
        option.value = atlet.id_user;
        option.textContent = atlet.nama;
        selectAtlet.appendChild(option);
    });

    // 4. Render data default (Atlet urutan pertama) saat halaman dimuat
    renderAtletInfo(daftarAtlet[0]);
    await renderCoachChart(daftarAtlet[0].id_user); 

    // 5. Event listener saat Pelatih mengganti pilihan atlet di dropdown
    selectAtlet.onchange = async (e) => {
        const selectedId = e.target.value;
        const selectedAtlet = daftarAtlet.find(a => a.id_user === selectedId);
        
        if (selectedAtlet) {
            renderAtletInfo(selectedAtlet);     
            await renderCoachChart(selectedId);       
        }
    };
}

// Fungsi pembantu untuk mencetak info biodata atlet
function renderAtletInfo(atlet) {
    const infoContainer = document.getElementById('coach-atlet-info');
    if(!infoContainer) return;
    
    infoContainer.innerHTML = `
    <p><strong>Nama:</strong> ${atlet.nama}</p>
    <p><strong>Usia / Tinggi:</strong> ${atlet.usia} Tahun / ${atlet.tinggi_cm} cm</p>
    <p><strong>Level:</strong> <span class="badge">${atlet.level || 'Beginner 1'}</span></p>
    <p><strong>Kelemahan Utama:</strong> <span class="text-danger">${atlet.kelemahanUtama || 'Belum diidentifikasi'}</span></p>
    `;
}

// Fungsi khusus membuat grafik berdasarkan riwayat assesment atlet yang dipilih
// --- FUNGSI KHUSUS GRAFIK PELATIH (5 GARIS INDIKATOR) ---
// --- FUNGSI KHUSUS GRAFIK PELATIH (LINE & RADAR) ---
async function renderCoachChart(targetUserId) {
    const ctxLine = document.getElementById('chart-coach-atlet-progress');
    const ctxRadar = document.getElementById('chart-coach-radar');
    
    // Hancurkan chart lama agar tidak bertumpuk
    if(chartMingguan) chartMingguan.destroy();
    if(chartRadar) chartRadar.destroy();

    if(!ctxLine || !ctxRadar) return;

    const riwayat = await fetchAPI('tb_riwayat_assessment') || [];
    const masterAss = await fetchAPI('tb_master_assessment') || [];
    
    // Filter riwayat HANYA milik atlet yang dipilih
    const riwayatTarget = targetUserId ? riwayat.filter(r => r.user_id === targetUserId) : [];

    // Jika belum ada data sama sekali
    if (riwayatTarget.length === 0) {
        chartMingguan = new Chart(ctxLine.getContext('2d'), {
            type: 'line', data: { labels: ['Belum Ada Data'], datasets: [] }
        });
        chartRadar = new Chart(ctxRadar.getContext('2d'), {
            type: 'radar', data: { labels: ['Kosong'], datasets: [] }
        });
        return;
    }

    // ====================================================================
    // BAGIAN 1: KALKULASI GRAFIK LABA-LABA (RADAR) - NILAI TERBARU
    // ====================================================================
    const radarLabels = [];
    const radarData = [];

    masterAss.forEach(ass => {
        // Ambil nama pukulan tanpa kata "Assessment"
        radarLabels.push(ass.nama.replace(' Assessment', ''));

        // Cari riwayat khusus untuk tes ini
        const tesKategoriIni = riwayatTarget.filter(r => r.id_assessment === ass.id_assessment);
        
        if (tesKategoriIni.length > 0) {
            // Urutkan dan ambil yang PALING BARU (Index 0)
            tesKategoriIni.sort((a, b) => new Date(b.tanggal) - new Date(a.tanggal));
            const tesTerbaru = tesKategoriIni[0];
            
            // Ekstrak skor
            let m = tesTerbaru.hasil_metrik || {};
            if (typeof m === 'string') { try { m = JSON.parse(m); } catch(e){} }
            const skorAkurasi = m["Akurasi"] ? m["Akurasi"].skor_1_10 : 0;
            const skorKonsistensi = m["Konsistensi"] ? m["Konsistensi"].skor_1_10 : 0;
            
            radarData.push((skorAkurasi + skorKonsistensi) / 2);
        } else {
            radarData.push(0); // Jika belum pernah dites, nilainya 0
        }
    });

    chartRadar = new Chart(ctxRadar.getContext('2d'), {
        type: 'radar',
        data: {
            labels: radarLabels,
            datasets: [{
                label: 'Skor Penguasaan Terkini',
                data: radarData,
                backgroundColor: 'rgba(76, 175, 80, 0.3)', // Hijau Lapangan transparan
                borderColor: '#4CAF50',
                pointBackgroundColor: '#1E56A0', // Titik Biru
                pointBorderColor: '#fff',
                pointHoverBackgroundColor: '#fff',
                pointHoverBorderColor: '#1E56A0',
                borderWidth: 2
            }]
        },
        options: {
            responsive: true,
            scales: {
                r: {
                    angleLines: { display: true, color: 'rgba(0,0,0,0.1)' },
                    suggestedMin: 0,
                    suggestedMax: 10,
                    ticks: { stepSize: 2, backdropColor: 'transparent' }
                }
            },
            plugins: { legend: { display: false } } // Legend disembunyikan agar rapi
        }
    });

    // ====================================================================
    // BAGIAN 2: KALKULASI GRAFIK GARIS (LINE) - HISTORIS PERKEMBANGAN
    // ====================================================================
    const rawDates = riwayatTarget.map(r => dayjs(r.tanggal).format('DD MMM'));
    const uniqueDates = [...new Set(rawDates)].sort((a, b) => dayjs(a, 'DD MMM').valueOf() - dayjs(b, 'DD MMM').valueOf());

    const lineColors = ['#1E56A0', '#4CAF50', '#F44336', '#FF9800', '#9C27B0'];

    const datasetsConfig = masterAss.map((ass, index) => {
        const dataPoints = uniqueDates.map(tglLabel => {
            const rekamJejak = riwayatTarget.filter(r => 
                dayjs(r.tanggal).format('DD MMM') === tglLabel && r.id_assessment === ass.id_assessment
                );

            if (rekamJejak.length > 0) {
                let totalGabungan = 0;
                rekamJejak.forEach(rec => {
                    let m = rec.hasil_metrik || {};
                    if (typeof m === 'string') { try { m = JSON.parse(m); } catch(e){} }
                    const sAkurasi = m["Akurasi"] ? m["Akurasi"].skor_1_10 : 0;
                    const sKonsistensi = m["Konsistensi"] ? m["Konsistensi"].skor_1_10 : 0;
                    totalGabungan += (sAkurasi + sKonsistensi) / 2;
                });
                return (totalGabungan / rekamJejak.length).toFixed(1);
            } else {
                return null;
            }
        });

        return {
            label: ass.nama.replace(' Assessment', ''),
            data: dataPoints,
            borderColor: lineColors[index % lineColors.length],
            backgroundColor: lineColors[index % lineColors.length] + '33',
            borderWidth: 2, tension: 0.4, spanGaps: true, pointRadius: 3
        };
    });

    chartMingguan = new Chart(ctxLine.getContext('2d'), {
        type: 'line',
        data: { labels: uniqueDates, datasets: datasetsConfig },
        options: {
            responsive: true,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { position: 'top', labels: { boxWidth: 8, font: { size: 10 } } }
            },
            scales: { y: { beginAtZero: true, max: 10 } }
        }
    });
}


/* ==========================================================================
   5. HELPER: CHART.JS & THREE.JS
   ========================================================================== */
   
   // --- FUNGSI MENGAMBIL DATA AKTUAL UNTUK GRAFIK ---

   async function renderChart(canvasId, title) {
    const ctx = document.getElementById(canvasId).getContext('2d');
    
    // Hancurkan chart lama jika ada agar tidak tumpang tindih
    if(chartMingguan) chartMingguan.destroy();

    // 1. Ambil data aktual dari database lokal
    const realData = await getChartDataFromAssessment();

    // 2. Render chart dengan data tersebut
    chartMingguan = new Chart(ctx, {
        type: 'line',
        data: {
            labels: realData.labels, // Sumbu X: Tanggal dari Assessment
            datasets: [{
                label: title,
                data: realData.data, // Sumbu Y: Rata-rata Skor
                borderColor: '#4CAF50',
                backgroundColor: 'rgba(76, 175, 80, 0.2)',
                tension: 0.3, // Membuat garis melengkung halus
                fill: true
            }]
        },
        options: {
            responsive: true,
            scales: { 
                y: { 
                    beginAtZero: true, 
                    max: 10 // Skala maksimal nilai adalah 10
                } 
            }
        }
    });
}

// --- FUNGSI PENGAMBIL DATA CHART ---
async function getChartDataFromAssessment() {
    const session = JSON.parse(sessionStorage.getItem('app_session'));
    const riwayat = await fetchAPI('tb_riwayat_assessment') || [];
    
    // Filter HANYA data milik user yang sedang aktif
    const riwayatUser = riwayat.filter(r => r.user_id === session.id_user);

    if(riwayatUser.length === 0) {
        return { labels: ['Belum Ada Data'], data: [0] };
    }

    const groupedData = {};
    riwayatUser.forEach(r => {
        const tgl = dayjs(r.tanggal).format('DD MMM');
        if (!groupedData[tgl]) groupedData[tgl] = [];
        
        let parsedMetrik = r.hasil_metrik || {};
        if (typeof parsedMetrik === 'string') { try { parsedMetrik = JSON.parse(parsedMetrik); } catch(e){} }
        // Ambil nilai properti skor_1_10 dari objek bersarang
        const nilaiSkor = Object.values(parsedMetrik).map(m => m.skor_1_10);
        const rataRata = nilaiSkor.reduce((a, b) => a + b, 0) / nilaiSkor.length;
        
        groupedData[tgl].push(rataRata);
    });

    const labels = Object.keys(groupedData).sort((a,b) => dayjs(a).valueOf() - dayjs(b).valueOf());
    const data = labels.map(tgl => {
        const kumpulanSkor = groupedData[tgl];
        const avgHarian = kumpulanSkor.reduce((a, b) => a + b, 0) / kumpulanSkor.length;
        return avgHarian.toFixed(1); 
    });

    return { labels: labels, data: data };
}

// --- FUNGSI PENGATURAN AKUN ---
// --- FUNGSI PENGATURAN AKUN (MULTI-ROLE) ---
async function renderAccountForm() {
    const session = JSON.parse(sessionStorage.getItem('app_session'));
    const usersDB = await fetchAPI('tb_users') || [];
    
    // Cari index user aktif di database
    const userIndex = usersDB.findIndex(u => u.id_user === session.id_user);
    if(userIndex === -1) return;

    const akun = usersDB[userIndex];
    
    // Referensi Form DOM
    const formAtlet = document.getElementById('account-form');
    const formPelatih = document.getElementById('account-form-pelatih');

    // ==========================================
    // LOGIKA RENDER UNTUK ATLET
    // ==========================================
    if (session.role === 'atlet') {
        if(formPelatih) formPelatih.style.display = 'none';
        if(formAtlet) formAtlet.style.display = 'block';

        // Isi form dengan data atlet
        document.getElementById('acc-nama').value = akun.nama || '';
        document.getElementById('acc-username').value = akun.username || '';
        document.getElementById('acc-password').value = akun.password || '';
        document.getElementById('acc-usia').value = akun.usia || '';
        document.getElementById('acc-tinggi').value = akun.tinggi_cm || '';
        document.getElementById('acc-lama').value = akun.lamaLatihan_bulan || '';
        document.getElementById('acc-level').value = akun.level || 'Beginner 1';
        document.getElementById('acc-kelemahan').value = akun.kelemahanUtama || '';

        // Handle Simpan Atlet
        const btnSave = document.getElementById('btn-save-account');
        btnSave.onclick = async () => {
            akun.nama = document.getElementById('acc-nama').value;
            akun.username = document.getElementById('acc-username').value;
            akun.password = document.getElementById('acc-password').value;
            akun.usia = parseInt(document.getElementById('acc-usia').value) || 0;
            akun.tinggi_cm = parseInt(document.getElementById('acc-tinggi').value) || 0;
            akun.lamaLatihan_bulan = parseInt(document.getElementById('acc-lama').value) || 0;
            akun.level = document.getElementById('acc-level').value;
            akun.kelemahanUtama = document.getElementById('acc-kelemahan').value;

            await updateUserData(usersDB, userIndex, akun, session);
            keatas();
            navigateTo('view-athlete-home');
        };
    } 
    // ==========================================
    // LOGIKA RENDER UNTUK PELATIH
    // ==========================================
    else if (session.role === 'pelatih') {
        if(formAtlet) formAtlet.style.display = 'none';
        if(formPelatih) formPelatih.style.display = 'block';

        // Isi form dengan data pelatih
        document.getElementById('acc-plt-nama').value = akun.nama || '';
        document.getElementById('acc-plt-email').value = akun.email || '';
        document.getElementById('acc-plt-username').value = akun.username || '';
        document.getElementById('acc-plt-password').value = akun.password || '';
        document.getElementById('acc-plt-spesialisasi').value = akun.spesialisasi || 'Teknik Dasar';

        // Handle Simpan Pelatih
        const btnSavePlt = document.getElementById('btn-save-account-plt');
        btnSavePlt.onclick = async () => {
            akun.nama = document.getElementById('acc-plt-nama').value;
            akun.email = document.getElementById('acc-plt-email').value;
            akun.username = document.getElementById('acc-plt-username').value;
            akun.password = document.getElementById('acc-plt-password').value;
            akun.spesialisasi = document.getElementById('acc-plt-spesialisasi').value;

            await updateUserData(usersDB, userIndex, akun, session);
            // Tambahkan kode ini untuk mengalihkan ke beranda pelatih
            navigateTo('view-coach-home');
        };
    }
}

// Fungsi Helper untuk melakukan penyimpanan data (Mencegah pengulangan kode)
async function updateUserData(usersDB, userIndex, updatedAkun, session) {
    // 1. Simpan ke backend
    await fetchAPI(`tb_users/${updatedAkun.id_user}`, 'PUT', updatedAkun);
    
    // 2. Update data session jika nama diubah
    session.nama = updatedAkun.nama;
    sessionStorage.setItem('app_session', JSON.stringify(session));

    showToast('✅ Profil berhasil diperbarui!', 'success');
    
    // 3. Update nama di Beranda jika elemen sapaan tersedia di layar
    if(document.getElementById('welcome-name')) {
        document.getElementById('welcome-name').textContent = `Selamat datang, ${updatedAkun.nama}!`;
    }
    if(document.getElementById('welcome-level') && updatedAkun.level) {
        document.getElementById('welcome-level').textContent = updatedAkun.level;
    }

}



// --- FUNGSI PENGATURAN AKUN ---


/* ==========================================================================
   FITUR MATERI & ANIMASI 3D
   ========================================================================== */
/* ==========================================================================
   FITUR MATERI & ANIMASI 3D (UX Diperbarui)
   ========================================================================== */
   function renderMaterial3D() {
    const dataMateri =  materi_json; // JSON.parse(localStorage.getItem('dataMateri')) || [];
    
    // Ambil elemen DOM
    const listView = document.getElementById('materi-list-view');
    const detailView = document.getElementById('materi-detail-view');
    const containerButtons = document.getElementById('materi-buttons');
    const btnKembaliList = document.querySelectorAll('.btn-kembali');

    // RESET STATE: Tampilkan List, Sembunyikan Detail saat menu diakses dari Navigasi
    listView.style.display = 'block';
    detailView.style.display = 'none';
    containerButtons.innerHTML = ''; // Bersihkan tombol lama

    if (dataMateri.length === 0) {
        containerButtons.innerHTML = '<p class="text-danger">Data materi belum tersedia.</p>';
        return;
    }

    // FUNGSI TOMBOL KEMBALI
    btnKembaliList.forEach(btn => {
        btn.onclick = () => {
            stopMateriVideo();
            detailView.style.display = 'none';
            listView.style.display = 'block';
            // tidak perlu stop materi3DViewer karena sudah pakai iframe
            
            window.scrollTo({ top: 0, behavior: 'smooth' }); // Scroll otomatis ke atas
        };
    });


    // Jika viewer modal belum disiapkan
    if (!window.modalViewerReady) {
        setup3DButtons(); // Pasang event listener tombol penutup modal
        setupVideoFullscreenControls(); // Pasang event listener modal fullscreen & zoom video
        window.modalViewerReady = true;
    }


    // RENDER TOMBOL DAFTAR MATERI
    dataMateri.forEach(materi => {
        const btn = document.createElement('button');
        
        // Styling langsung via JS agar terlihat seperti card menu yang bisa diklik
        btn.style.width = '100%';
        btn.style.textAlign = 'left';
        btn.style.padding = '15px';
        btn.style.backgroundColor = 'var(--white)';
        btn.style.color = 'var(--dark-text)';
        btn.style.border = '1px solid var(--border-color)';
        btn.style.borderRadius = '10px';
        btn.style.cursor = 'pointer';
        btn.style.boxShadow = '0 2px 4px rgba(0,0,0,0.02)';
        
        // Desain isi tombol: Ikon, Judul, dan tanda panah ">"
        btn.innerHTML = `
        <div style="display: flex; justify-content: space-between; align-items: center;">
        <div>
        <i class="fas fa-cube" style="color: var(--primary-blue); margin-right: 12px; font-size: 1.2rem;"></i> 
        <strong style="font-size: 1.05rem;">${materi.judul}</strong>
        </div>
        <i class="fas fa-chevron-right" style="color: #bbb;"></i>
        </div>
        `;

        // SAAT MATERI DIKLIK
        btn.onclick = () => {
            // 1. Ganti Tampilan: Sembunyikan List, Munculkan Detail
            listView.style.display = 'none';
            detailView.style.display = 'block';

            // 2. Isi konten Teks
            document.getElementById('materi-title').textContent = materi.judul;
            document.getElementById('materi-desc').textContent = materi.deskripsi;
            //linkTo(materi.animasi);

            const stepsContainer = document.getElementById('materi-steps');
            stepsContainer.innerHTML = ''; 
            
            if (materi.langkah && materi.langkah.length > 0) {
                materi.langkah.forEach(langkah => {
                    const li = document.createElement('li');
                    li.textContent = langkah;
                    li.style.marginBottom = '8px';
                    stepsContainer.appendChild(li);
                });
            } else {
                stepsContainer.innerHTML = '<li>Tidak ada detail langkah.</li>';
            }

            // ========================================================
            // 5. PERCABANGAN MEDIA: VIDEO MP4 ATAU MODEL 3D
            // ========================================================
            const canvasContainer = document.getElementById('canvas-container');
            const videoContainer = document.getElementById('video-materi-container');
            const videoPlayer = document.getElementById('materi-video-player');
            const hasVideoMp4 = typeof materi.video === 'string' && materi.video.toLowerCase().includes('.mp4');

            if (hasVideoMp4 && videoContainer && videoPlayer) {
                if (canvasContainer) canvasContainer.style.display = 'none';
                videoContainer.style.display = 'block';

                videoPlayer.pause();
                videoPlayer.src = materi.video;
                videoPlayer.load();
            } else {
                stopMateriVideo();
                if (videoContainer) videoContainer.style.display = 'none';
                if (canvasContainer) canvasContainer.style.display = 'flex';

                const btnOpenModal = document.getElementById('btn-open-3d-modal');
                if (btnOpenModal) {
                    // Simpan index animasi pada atribut data
                    btnOpenModal.dataset.animasiIndex = materi.animasi;
                    
                    // Hapus event listener lama agar tidak tertumpuk jika diklik berkali-kali
                    btnOpenModal.onclick = null;
                    btnOpenModal.onclick = () => {
                        const animIdx = btnOpenModal.dataset.animasiIndex;
                        const iframe = document.getElementById('iframe-3d-viewer');
                        const modal = document.getElementById('modal-3d-viewer');
                        
                        if (iframe && modal) {
                            iframe.src = `./fullView/fbx_viewer.html?${animIdx}`;
                            modal.style.display = 'block';
                            document.body.style.overflow = 'hidden'; // cegah scroll di belakang modal
                        }
                    };
                }
            }
        };

        containerButtons.appendChild(btn);
    });
}

// Fungsi untuk menyiapkan logika penutupan modal 3D
function setup3DButtons() {
    const btnCloseModal = document.getElementById('btn-close-3d-modal');
    if (btnCloseModal) {
        btnCloseModal.onclick = () => {
            const modal = document.getElementById('modal-3d-viewer');
            const iframe = document.getElementById('iframe-3d-viewer');
            if (modal && iframe) {
                modal.style.display = 'none';
                iframe.src = ""; // Kosongkan URL agar iframe berhenti memproses rendering
                document.body.style.overflow = 'auto'; // kembalikan scroll
            }
        };
    }
}

function stopMateriVideo() {
    const videoPlayer = document.getElementById('materi-video-player');
    const videoFullscreen = document.getElementById('materi-video-fullscreen');
    const modalFullscreen = document.getElementById('modal-video-fullscreen');

    if (videoPlayer) {
        videoPlayer.pause();
        videoPlayer.removeAttribute('src');
        videoPlayer.load();
    }
    if (videoFullscreen) {
        videoFullscreen.pause();
        videoFullscreen.removeAttribute('src');
        videoFullscreen.load();
    }
    if (modalFullscreen && modalFullscreen.style.display !== 'none') {
        modalFullscreen.style.display = 'none';
        document.body.style.overflow = 'auto';
    }
}

function setupVideoFullscreenControls() {
    const btnOpen = document.getElementById('btn-fullscreen-video');
    const btnClose = document.getElementById('btn-close-video-fullscreen');
    const modal = document.getElementById('modal-video-fullscreen');
    const inlineVideo = document.getElementById('materi-video-player');
    const fsVideo = document.getElementById('materi-video-fullscreen');
    const btnZoomIn = document.getElementById('btn-video-zoom-in');
    const btnZoomOut = document.getElementById('btn-video-zoom-out');
    const btnZoomReset = document.getElementById('btn-video-zoom-reset');
    const zoomLabel = document.getElementById('video-zoom-label');

    if (!btnOpen || !modal || !inlineVideo || !fsVideo) return;

    let currentZoom = 1.0;
    const applyZoom = (scale) => {
        currentZoom = Math.min(3.0, Math.max(1.0, Math.round(scale * 100) / 100));
        fsVideo.style.transform = `scale(${currentZoom})`;
        if (zoomLabel) zoomLabel.textContent = `${Math.round(currentZoom * 100)}%`;
    };

    btnOpen.onclick = () => {
        if (!inlineVideo.src) return;
        const savedTime = inlineVideo.currentTime || 0;
        const wasPlaying = !inlineVideo.paused;
        inlineVideo.pause();

        applyZoom(1.0);
        fsVideo.src = inlineVideo.src;
        fsVideo.load();
        fsVideo.onloadedmetadata = () => {
            if (savedTime > 0 && savedTime < fsVideo.duration) {
                fsVideo.currentTime = savedTime;
            }
            if (wasPlaying) {
                fsVideo.play().catch(() => {});
            }
        };

        modal.style.display = 'block';
        document.body.style.overflow = 'hidden';
    };

    const closeFullscreen = () => {
        const savedTime = fsVideo.currentTime || 0;
        fsVideo.pause();
        modal.style.display = 'none';
        document.body.style.overflow = 'auto';

        if (inlineVideo.src && savedTime > 0) {
            inlineVideo.currentTime = savedTime;
        }
        applyZoom(1.0);
    };

    if (btnClose) btnClose.onclick = closeFullscreen;
    if (btnZoomIn) btnZoomIn.onclick = () => applyZoom(currentZoom + 0.25);
    if (btnZoomOut) btnZoomOut.onclick = () => applyZoom(currentZoom - 0.25);
    if (btnZoomReset) btnZoomReset.onclick = () => applyZoom(1.0);
}

function keatas(){
    setTimeout(function(){
        console.log('naik')
        window.scrollTo({
            top: 0,
            behavior: 'smooth'
        })
    }, 1000)
}

function createTombolFoto(id_latihan){
    let tombol = document.createElement('button');
    tombol.textContent = "tekan";
    tombol.onclick = () => {
        bukaFoto(id_latihan);
    }
    document.getElementById(id_latihan).appendChild(tombol);
}

let currentViewerInstance = null;

function setupViewerJs(imgElement) {
    if (typeof Viewer === 'undefined') return;

    if (currentViewerInstance) {
        currentViewerInstance.destroy();
        currentViewerInstance = null;
    }

    currentViewerInstance = new Viewer(imgElement, {
        inline: false,
        button: true,
        navbar: false,
        title: false,
        toolbar: {
            zoomIn: 1,
            zoomOut: 1,
            oneToOne: 1,
            reset: 1,
            rotateLeft: 1,
            rotateRight: 1,
            flipHorizontal: 1,
            flipVertical: 1,
        },
        zIndex: 20000, // Di atas modal backdrop (10001)
        transition: true
    });
}

async function bukaFoto(id_latihan) {
    const modal = document.getElementById('modal-view-foto');
    const img = document.getElementById('img-modal-view-target');
    const btnClose = document.getElementById('btn-close-view-foto');
    const btnFullscreen = document.getElementById('btn-fullscreen-zoom-foto');
    const hintText = document.getElementById('foto-zoom-hint');

    if (!modal || !img) return;

    // Reset status & gambar
    img.style.display = 'none';
    img.src = '';
    if (btnFullscreen) btnFullscreen.style.display = 'none';
    if (hintText) hintText.style.display = 'none';

    let infoStatus = document.getElementById('modal-view-foto-status');
    if (!infoStatus) {
        infoStatus = document.createElement('p');
        infoStatus.id = 'modal-view-foto-status';
        infoStatus.style.padding = '20px';
        infoStatus.style.color = '#666';
        infoStatus.style.fontSize = '0.95rem';
        img.parentNode.insertBefore(infoStatus, img);
    }
    infoStatus.textContent = 'Memuat bukti foto latihan...';
    infoStatus.style.display = 'block';

    // Tampilkan modal
    modal.style.display = 'block';

    // Handler tutup modal
    if (btnClose) {
        btnClose.onclick = () => {
            modal.style.display = 'none';
            if (currentViewerInstance) {
                currentViewerInstance.destroy();
                currentViewerInstance = null;
            }
        };
    }

    // Handler tombol Buka Layar Penuh (Zoom)
    if (btnFullscreen) {
        btnFullscreen.onclick = () => {
            if (currentViewerInstance) {
                currentViewerInstance.show();
            } else if (typeof Viewer !== 'undefined' && img.src) {
                setupViewerJs(img);
                if (currentViewerInstance) currentViewerInstance.show();
            }
        };
    }

    try {
        // 1. Cek di memori lokal jika sudah ada
        let fotoData = (window.riwayatFotoMap && window.riwayatFotoMap[id_latihan]) ? window.riwayatFotoMap[id_latihan] : null;

        // 2. Jika belum ada di memori, ambil dari endpoint database via id_latihan
        if (!fotoData) {
            const data = await fetchAPI(`tb_riwayat_latihan/${id_latihan}`);
            if (data && data.foto && data.foto.trim() !== '') {
                fotoData = data.foto;
                window.riwayatFotoMap = window.riwayatFotoMap || {};
                window.riwayatFotoMap[id_latihan] = fotoData;
            }
        }

        if (fotoData) {
            img.src = fotoData;
            img.style.display = 'block';
            infoStatus.style.display = 'none';
            if (btnFullscreen) btnFullscreen.style.display = 'flex';
            if (hintText) hintText.style.display = 'block';

            // Inisialisasi Viewer.js agar foto bisa diklik langsung untuk Fullscreen & Zoom
            setupViewerJs(img);
        } else {
            infoStatus.textContent = 'Tidak ada bukti foto untuk latihan ini.';
            if (btnFullscreen) btnFullscreen.style.display = 'none';
            if (hintText) hintText.style.display = 'none';
        }
    } catch (err) {
        console.error('Gagal mengambil foto latihan:', err);
        infoStatus.textContent = 'Gagal memuat foto latihan.';
    }
}
window.bukaFoto = bukaFoto;
