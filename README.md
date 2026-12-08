# Goodluch — Prototipe Storefront dan Live 3D Garment Preview

Goodluch adalah prototipe toko pakaian dengan katalog, detail produk, pilihan varian, keranjang, checkout simulasi, konfirmasi order, dan tracking demo. Fitur eksperimennya adalah **live 3D garment preview**: pose dari kamera perangkat menggerakkan skeleton dan garment lokal.

Data produk serta stok masih mock. Keranjang dan order demo disimpan di `localStorage` browser (`goodluch-demo-cart-v1` dan `goodluch-demo-orders-v1`). Backend bisnis, akun pelanggan, admin, inventori produksi, pembayaran, fulfillment, dan integrasi kurir belum tersedia. PRD menggambarkan tujuan yang lebih luas; README ini merangkum implementasi yang ada.

## Status dan bukti pemeriksaan

**Milestone saat ini: Fase 2B parsial + 3A–3B parsial.** Rasio lengan memakai lebar bahu; IK dua ruas analitik (wrist prioritas, elbow sebagai pole); jangkauan L1+L2 dengan proyeksi; limit rotasi 2,4 / 2,2. Diagnostik cuff mengonversi vertex skinned mesh-local → world sebelum jarak ke wrist bone. Rig memuat `wrist.L`/`wrist.R`; skin cuff mengikuti forearm. Profil torso GLB lebih lebar/dalam; ukuran on-screen dari `groupScale` placement. Coverage/occlusion baju asli = Fase 4, belum diklaim. Review QA Fase 1 belum lulus. Webcam / INBook belum terverifikasi.

Pengukuran `VID_20261204` pada daftar landmark yang sama (SHA `f8915abc…04b4`), 8 Desember 2026, 369 sampel, 348 frame dibandingkan, 21 ditolak (setelah two-bone IK):

| Kolom | Bahu | Siku | Pergelangan | Cakupan |
| --- | --- | --- | --- | --- |
| Baseline torso (filtered→skeleton) | median 1,55% | median 24,50% | median 14,51% | 348 dibandingkan |
| 2A rumus bahu + IK dua ruas 2B | median 1,55% | median 12,52% | median ~0% (p95 37,55%) | 348 yang sama, 0 hilang |

Sebelum IK (commit `005de45`): torso wrist median 32,80% / bahu-path wrist 14,76%; elbow torso 16,77% / bahu-path 6,28%. Trade-off: wrist median turun, elbow residual naik saat landmark siku tidak konsisten dengan L1+L2. Kelas jangkauan tetap 225 `too_far`, 455 `reachable`, 15 `clamped`, 1 `low_confidence`. Batas rotasi 2,4 / 2,2. Jam replay = waktu media (bukan milidetik perangkat). Bukan hasil webcam INBook.

Pemeriksaan pada working tree **8 Desember 2026**, setelah perbaikan 2B:

| Pemeriksaan | Hasil | Batas bukti |
| --- | --- | --- |
| `npm test` | Lulus: 19 berkas, 212/212 tes | Bukan pengukuran FPS perangkat / INBook |
| `npm run typecheck` | Lulus | Konsistensi tipe |
| `npm run build` | Lulus | Build produksi; bukan validasi visual |
| Cuff mesh vs wrist bone | World-space setelah `localToWorld`; transform parent non-identitas + GLB solve | Bukan bukti fotorealistis / ukuran cm |
| Counterexample elbow tidak konsisten | Wrist residual &lt;5% panjang rantai pada skeleton Three.js | Sintetis; bukan video pengguna |
| Visual GLB over video | Belum diambil pada sesi ini | Fixture MP4 ada; screenshot live belum |
| Review QA Fase 1 | Belum direview | Bukan bukti lulus QA |

Contoh angka fixture filter pada interval 0,016 detik: simpangan baku posisi diam turun dari **0,548 menjadi 0,352 px**, dan error 50 ms setelah gerakan cepat turun dari **71,893 menjadi 12,314 px**. Gerakan lambat memiliki waktu respons 63% yang meningkat dari **72 menjadi 88 ms**; perbaikan ini memiliki tradeoff, bukan percepatan semua gerakan. Angka lengkap untuk beberapa pola dan delta waktu ada di modul baseline tersebut.

Istilah status dalam dokumentasi:

- **Direncanakan:** spesifikasi tersedia, pekerjaan atau pengukurannya belum dilakukan.
- **Teruji sintetis:** hasil dihitung dan diperiksa pada fixture deterministik.
- **Terverifikasi perangkat:** skenario benar-benar diamati pada perangkat yang disebutkan, disertai metrik dan batasnya.
- **Direview QA:** hasil beserta keterbatasannya sudah ditinjau; catat keputusan lulus atau perlu perbaikan secara terpisah.

## Stack dan susunan proyek

| Bagian | Implementasi |
| --- | --- |
| Framework | Next.js 16.4.6, App Router |
| UI | React 19.3.1, TypeScript, Tailwind CSS 4.3.5 |
| Garment dan skeleton | Three.js, GLB serta mesh procedural |
| Pelacakan lokal | MediaPipe Tasks Vision 1.2.2, pose dan segmentation |
| Verifikasi | Vitest 3, TypeScript, build Next.js |
| Penyimpanan demo | Data katalog lokal dan `localStorage` browser |

`app` berisi route dan layout. `components` berisi UI toko, state browser, serta modal try-on. `lib` memuat katalog/order, koordinat, kamera, tracking, kalibrasi, filter, solver, aset, mask, metrik, dan tes regresi. `workers` memuat worker MediaPipe; `public` memuat aset lokal dan fixture; `scripts` memuat pembangun garment GLB. Tujuh dokumen di `plan` merinci urutan Fase 2.

Panduan Next.js yang relevan tersedia di `node_modules/next/dist/docs/`; baca sebelum mengubah kode sesuai [AGENTS.md](AGENTS.md). [PRD](PRD_Webstore_Virtual_TryOn_Live_Tracking.md) adalah referensi kebutuhan produk, bukan daftar fitur yang seluruhnya sudah selesai.

## Menjalankan proyek

```bash
npm install
npm run dev
```

Buka [localhost:3000](http://localhost:3000). Demo lokal tidak membutuhkan API key. Akses kamera membutuhkan izin pengguna dan konteks browser yang mendukung kamera, seperti localhost atau HTTPS.

```bash
npm test                 # seluruh regresi try-on dan pemeriksaan privasi
npm run typecheck        # pemeriksaan tipe
npm run build            # build produksi
npm run start            # menjalankan build produksi
npm run build:garment    # membangun ulang GLB longsleeve lokal
```

## Route dan alur toko

| Route | Fungsi saat ini |
| --- | --- |
| `/` | Beranda brand |
| `/products` | Katalog mock dengan pencarian, filter kategori/ukuran/stok, dan urutan harga |
| `/products/[slug]` | Detail produk, panduan ukuran, pilihan varian, dan akses live preview |
| `/cart` | Keranjang demo yang persisten di browser |
| `/checkout` | Pembuatan order simulasi; tidak memproses pembayaran |
| `/order/[id]` | Konfirmasi order demo lokal |
| `/tracking` | Pencarian order lokal; `GL-DEMO-001` membuka timeline contoh |

Gunakan profil browser bersih untuk memulai dengan keranjang dan order kosong. Status pengiriman dan stok tidak berasal dari layanan operasional.

## Pipeline try-on yang tersedia

Sebelum kamera aktif, modal menampilkan model 3D yang dapat diputar. Kamera dimulai setelah **Try it live** lalu **Allow camera & start**, dengan `facingMode: "user"`, resolusi ideal 1280 × 720, dan audio nonaktif.

1. **Sumber dan koordinat:** video kamera atau fixture lokal menjadi sumber inferensi. Landmark hasil inferensi dipetakan melalui cover crop dan mirror selfie sekali ke piksel stage; tampilan video dan compositing mengikuti pemetaan yang sama. Input inferensi tidak diasumsikan sudah di-mirror.
2. **Inferensi lokal:** worker menjalankan MediaPipe pose dan segmentation. Scheduler menampung satu pekerjaan berjalan dan satu frame menunggu; frame lebih baru mengganti antrean menunggu. Render menggunakan jadwal tersendiri.
3. **Fallback:** jika worker tidak tersedia atau gagal, inferensi memakai **main-thread blocking**. Delegate GPU/CPU dan alasan fallback dilaporkan setelah inisialisasi berhasil; keberadaan worker di kode tidak membuktikan jalur itu aktif di setiap perangkat.
4. **Tracking dan filter:** state `acquiring`, `tracking`, `degraded`, dan `lost` membedakan kualitas observasi. Reuse pose/sendi dibatasi 500 ms; umur observasi dan sendi held ditampilkan. Landmark yang diterima memakai filter One Euro; quaternion solver live diterapkan langsung agar smoothing tidak bertumpuk.
5. **Kalibrasi dan solver:** proporsi relatif dihitung dari sampel yang lolos pemeriksaan confidence, memakai median dan batas rasio. Kalibrasi membutuhkan sedikitnya 8 sampel selama 800 ms, lalu dikunci sampai reset. Solver lengan bekerja parent-first: putar lengan atas, perbarui matriks, baca siku aktual, kemudian selesaikan lengan bawah terhadap parent terbaru.
6. **Placement, render, dan compositing:** kamera runtime adalah `PerspectiveCamera` FOV vertikal 55°. Arah bahu world menentukan yaw geometris; placement menyelesaikan skala dan posisi dari dua ray bahu, lebar bind skeleton, serta quaternion grup yang benar-benar diterapkan. Ini mengompensasi pemendekan rentang bahu saat berbelok, sambil tetap mengikuti jarak pengguna. Satu skala uniform diterapkan pada grup. Video menjadi latar, garment dirender di atasnya, lalu area kepala/tangan dikomposit dari video. Kualitas coverage dan occlusion belum dinyatakan lulus.

Yaw runtime kini `atan2(rightWorld.z - leftWorld.z, rightWorld.x - leftWorld.x)` pada world MediaPipe yang X-nya sudah di-mirror sekali. Vektor renderer memakai `(dx, -dy, -dz)`, sehingga tanda yaw mengikuti konvensi kamera aktif. Lebar world hanya menentukan arah, bukan dipakai sebagai ukuran badan terukur. Confidence bahu yang cukup diperlukan; sudut di luar ±0,70 rad dilaporkan sebagai `outside_supported_yaw`, memakai hold maksimum yang sudah ada lalu disembunyikan. Nilai clamp bukan izin merender pose sisi/punggung sebagai frontal.

Frame kamera tetap di perangkat. Model/WASM MediaPipe dapat dimuat dari CDN. Fitting, retargeting, skinning, dan compositing menggunakan algoritma lokal deterministik; tidak ada arsitektur upload frame, layanan virtual try-on remote, atau server GPU inference.

Produk pilot **Retro Racing Group Black Longsleeve** memakai `public/models/longsleeve-racing.glb`. Produk lain memakai kontrak aset per SKU (`coverage`, `templateId`, anchors) dan template kategori; mesh procedural tersedia bila tidak ada GLB. Kegagalan GLB yang diminta ditampilkan melalui banner fallback.

### Ruang koordinat dan satuan

| Ruang | Konvensi dan pemetaan |
| --- | --- |
| Sumber video | Piksel video asli; landmark MediaPipe ternormalisasi terhadap sumber |
| Crop dan mirror | Cover crop sesuai ukuran stage, lalu mirror horizontal sekali; canvas overlay tidak diberi mirror CSS tambahan |
| Stage | Piksel, +X ke kanan dan +Y ke bawah; residual dilaporkan dalam px |
| MediaPipe world | Estimasi koordinat world, bukan pengukuran anatomi; mapper membalik X untuk selfie, Z lebih kecil berarti lebih dekat kamera |
| Body frame | Basis kanan/atas/depan dari bahu dan pinggul untuk arah tubuh |
| Skeleton-local | Unit model ternormalisasi, +Y ke atas dan +Z ke kamera pada pose frontal; bukan sentimeter |
| Parent-bone | Rotasi child relatif terhadap transform parent yang sudah diperbarui; panjang efektif memperhitungkan transform ancestor |
| Renderer world | Kamera di origin melihat −Z; plane torso acuan z = −1,6. Skala grup mengubah unit model menjadi unit renderer, lalu kamera memproyeksikan kembali ke piksel stage |

Kedalaman world untuk siku/pergelangan dikonversi memakai rasio lebar bahu world terhadap lebar model dan skala grup. Helper ortografik lama tetap dipakai untuk perbandingan regresi; kamera live tetap perspektif.

## Menjalankan diagnostik skeleton

1. Buka [produk pilot dengan debug](http://localhost:3000/products/retro-racing-group-black-longsleeve?tryonDebug=1), buka modal try-on, lalu mulai kamera.
2. Tekan **D** atau klik **Debug** untuk panel metrik. Pilih **Skeleton only** untuk menyembunyikan mesh sambil memeriksa skeleton; garment tetap tersedia saat opsi dimatikan.
3. Gunakan **Reset calibration** untuk mengambil ulang proporsi. **Video source** memilih kamera atau dua fixture lokal yang didukung UI.

| Tampilan | Warna | Makna |
| --- | --- | --- |
| Mentah | Biru | Landmark sebelum filter; bukan anatomi yang terverifikasi |
| Filtered | Hijau mint | Landmark sesudah tracking/filter |
| Model | Jingga | Sendi skeleton aktual yang diproyeksikan kamera aktif setelah transform |
| Mentah–filtered | Ungu | Selisih akibat tracking/filter, bukan residual solver |
| Filtered–model | Kuning | Residual antara target filtered dan sendi model aktual |
| Lingkaran kosong | Sesuai set titik | Sendi held; bukan observasi baru |

Panel menampilkan inference FPS dan render FPS terpisah, durasi handoff/bitmap/inferensi/tracking-filter/solver/compositing/renderer-call beserta p95, umur source frame dan observasi, confidence tiap sendi, state tracking/kalibrasi, delegate, jalur inferensi, status aset/fallback, panjang ruas target/efektif, dan residual px serta persen rentang bahu. Baris **yaw / scale** memperlihatkan sudut world mentah (rad), skala solusi baru, dan status orientasi; skala tampil kosong bila observasi ditolak. Pesan belokan di luar dukungan tetap tampil saat pose sebelumnya sedang di-hold.

Durasi **renderer-call** mengukur pemanggilan renderer, bukan waktu GPU selesai atau motion-to-photon. Umur source frame dihitung sejak frame baru diketahui pipeline. Timestamp observasi diperbarui hanya saat hasil inferensi frame baru diterima; umur observasi terus bertambah pada render ulang tanpa hasil baru. Landmark hilang atau confidence rendah harus dibaca terpisah dari residual solver.

### Fixture visual dan pemeriksaan manual

| Fixture yang tersedia di pemilih UI | Peran |
| --- | --- |
| `public/fixtures/U need IT team Dm.mp4` | Referensi perilaku target garment mengikuti tubuh/lengan |
| `public/fixtures/hasil gagal.mp4` | Referensi kegagalan terdahulu pada pelacakan lengan |

Klip referensi bukan pengukuran sudut atau bukti teknologi yang dipakai pembuat klip. Folder `public/fixtures` diabaikan Git; pastikan berkas tersedia secara lokal. Rekaman ponsel atas layar laptop memiliki distorsi perspektif, refleksi, dan resampling, sehingga bukti visualnya terbatas.

Checklist QA yang **masih perlu diamati dan dicatat**: berdiri frontal, kedua lengan lurus, siku ditekuk, satu lengan diangkat, tangan di depan dada, tracking hilang sebentar lalu pulih, ganti produk GLB ke template lain, serta hentikan kamera dan pastikan stream berakhir. Catat perangkat, input, FPS inferensi/render, umur pose, residual, dan kegagalan. Target lama ≥20 FPS laptop/≥18 FPS ponsel adalah sasaran, bukan hasil pengukuran.

## Roadmap dan gerbang QA

| Fase | Fokus | Status dan gerbang |
| --- | --- | --- |
| 1 — Latensi dan metrik | Clock, umur pose, pengukuran pipeline, jadwal inferensi/render, filter, hold/recovery | **Parsial; menunggu review QA.** Regresi otomatis lulus; validasi visual dan performa perangkat belum terverifikasi |
| 2 — Orientasi dan proyeksi | Perspektif, skala tubuh, yaw, jangkar bahu, roll dan lengan pada belokan kecil | **Parsial.** Plan 01–04 teruji sintetis; Plan 05–07 belum selesai. Visual dan performa live belum dinyatakan lulus |
| 3 — Fitting garment 3D | Torso, bahu, ketiak, skin weights, lengan dan cuff | **Direncanakan.** Menunggu review Fase 2 |
| 4 — Coverage dan occlusion | Menutupi pakaian awal dan layering kepala/tangan/ponsel | **Direncanakan.** Menunggu review Fase 3 |
| 5 — Tampilan dan kesiapan demo | Material, tekstur, pencahayaan, pilihan garment dan perangkat sasaran | **Direncanakan.** Menunggu review Fase 4 |

Urutan tujuh plan Fase 2:

| Plan | Tujuan | Status |
| --- | --- | --- |
| [1 — Baseline belokan](plan/fase2_01_baseline_belokan.plan.md) | Catat skala, yaw dan residual pada 0°, ±15°, ±30° sebelum perubahan | Teruji sintetis; menunggu review QA |
| [2 — FOV tetap](plan/fase2_02_fov_tetap.plan.md) | Bandingkan FOV 50°/55°/60° dengan placement 55° dikunci | Teruji sintetis; keputusan tetap 55°, bukan kalibrasi perangkat |
| [3 — Skala stabil](plan/fase2_03_skala_stabil.plan.md) | Kompensasi perspektif memakai lebar bind, arah dan ray bahu | Diimplementasikan di runtime; teruji sintetis |
| [4 — Yaw belokan kecil](plan/fase2_04_yaw_belokan_kecil.plan.md) | Ganti gain kedalaman dengan arah bahu; laporkan sudut di luar dukungan | Diimplementasikan di runtime; teruji sintetis |
| [5 — Jangkar bahu](plan/fase2_05_jangkar_bahu.plan.md) | Ukur residual bahu aktual setelah skala dan yaw | Direncanakan; setelah Plan 4 |
| [6 — Roll dan lengan](plan/fase2_06_roll_dan_lengan.plan.md) | Pisahkan roll dari yaw dan pertahankan solver tanpa yaw ganda | Direncanakan; setelah Plan 5 |
| [7 — Bukti sudut](plan/fase2_07_bukti_sudut.plan.md) | Kumpulkan tabel sudut, hasil pemeriksaan dan batas untuk QA | Direncanakan; setelah Plan 6 |

Folder `plan` saat ini juga diabaikan Git: tautan di atas menunjuk dokumen lokal workspace dan dapat tidak tersedia pada clone baru. Fixture, angka baseline, dan tes berada di `lib`: [fixture orientasi](lib/tryon-orientation-fixture.ts), [baseline numerik](lib/tryon-orientation-baseline.ts), dan [tes orientasi](lib/tryon-orientation.test.ts). Plan 03–04 memperluas berkas yang sudah ada, helper kamera, renderer, serta panel/metrik diagnostik; tidak menambah berkas atau dependency. Jalur placement frontal lama tetap untuk reproduksi baseline sebelum perubahan, bukan fallback live ketika arah bahu tidak valid.

### Hasil sintetis Plan 01–02

Fixture memakai hierarchy `createSkeleton`, lebar sendi bahu bind **0,74 unit model**, stage **400 × 360 px**, titik tengah frontal **(220, 150) px**, rentang frontal **120 px**, dan kedalaman pivot bahu **−1,6 unit renderer**. Lebar/skala referensi dikunci saat berputar. Angka di tabel dibulatkan; modul baseline menyimpan presisi lebih tinggi.

| Yaw referensi | Skala rumus sekarang | Rasio frontal | Rentang target / model (px) | Residual L / R (px) | Residual L / R (% frontal) | Yaw rumus (rad) |
| --- | --- | --- | --- | --- | --- | --- |
| 0° | 0,750367 | 1,000000 | 120,000 / 120,000 | 0,000 / 0,000 | 0,000 / 0,000 | 0,000000 |
| −15° | 0,737713 | 0,983136 | 117,976 / 116,213 | 3,447 / 1,684 | 2,873 / 1,403 | +0,124233 |
| +15° | 0,715207 | 0,953143 | 114,377 / 109,218 | 0,242 / 4,917 | 0,202 / 4,098 | −0,124233 |
| −30° | 0,677426 | 0,902792 | 108,335 / 98,408 | 8,818 / 1,110 | 7,348 / 0,925 | +0,240000 |
| +30° | 0,633749 | 0,844586 | 101,350 / 86,061 | 4,491 / 10,798 | 3,743 / 8,998 | −0,240000 |

Penyusutan **9,72% pada −30° dan 15,54% pada +30°** mengonfirmasi efek rumus lama pada fixture ini. Perbedaan kedua arah berasal dari perspektif dengan tubuh bergeser 20 px dari pusat stage. Seri placement menerapkan yaw referensi yang diketahui, pitch/roll nol; bukan seluruh `updatePose` live. Kolom yaw rumus adalah **baseline lama**, dengan lebar world sintetis 0,4 m estimasi dan Z MediaPipe yang lebih kecil saat mendekati kamera. Tanda/gain baseline itu sudah dikoreksi secara geometris pada Plan 04; validasi pada input MediaPipe nyata tetap belum dilakukan.

| FOV pengujian | Residual L (px) | Residual R (px) | Maksimum (px) |
| --- | --- | --- | --- |
| 50° | 5,818 | 9,942 | 9,942 |
| 55° | <0,001 | <0,001 | <0,001 |
| 60° | 4,918 | 8,403 | 8,403 |

**Keputusan: tetap FOV runtime 55°.** Seluruh transform rig dan target frontal dikunci; hanya FOV kamera clone yang berubah. Target juga dibuat pada 55°, sehingga ini membuktikan konsistensi sintetis, bukan intrinsik webcam. Tes memeriksa angka tersimpan dengan toleransi **0,001 px**, skala/rasio **0,000001**, dan sudut **0,000001 rad**, serta memastikan tidak terjadi refit selama sweep.

Jalankan ulang pemeriksaan terarah dengan:

```bash
npm test -- lib/tryon-orientation.test.ts lib/tryon-camera.test.ts lib/arm-solver.test.ts
```

Setelah Plan 01–02, 36 tes terarah lulus. Setelah Plan 03–04, perintah yang sama mencakup **56 tes terarah**, dengan 38 tes orientasi; seluruh berkas tersebut juga lulus dalam suite 132 tes. Pengujian visual frontal/lengan, belokan live INBook, FPS perangkat, kalibrasi intrinsik, dan review QA tetap **belum terverifikasi/belum dilakukan**.

### Hasil Plan 03–04 dan batas untuk Plan 05–06

`TURN_BASELINE` tetap menyimpan angka sebelum perubahan; `TURN_AFTER` mencatat solusi baru pada target yang identik. Dengan pitch/roll nol:

| Yaw referensi | Rasio skala sebelum → sesudah | Yaw lama → baru (rad) | Residual maksimum sesudah (px) |
| --- | --- | --- | --- |
| 0° | 1,000000 → 1,000000 | 0 → 0 | <0,001 |
| −15° | 0,983136 → 1,000000 | +0,124233 → −0,261799 | <0,001 |
| +15° | 0,953143 → 1,000000 | −0,124233 → +0,261799 | <0,001 |
| −30° | 0,902792 → 1,000000 | +0,240000 → −0,523599 | <0,001 |
| +30° | 0,844586 → 1,000000 | −0,240000 → +0,523599 | <0,001 |

Skala baru **0,750366919714** pada kelima sudut. Batas stabilitas skala ditetapkan **1%**; geometri tepat ini diuji lebih ketat hingga **0,000001** untuk skala dan **0,001 px** untuk residual. Saat tubuh referensi bergeser ke samping, skala tetap; saat kedalamannya berubah dari −1,6 menjadi −2,0, skala tampak turun sesuai rasio **0,8**, bukan dikunci ke sampel pertama. Root offset nonzero dan hem yang berubah juga tercakup.

Tes integrasi menjalankan `updatePose` dengan hierarchy/fitting/solver nyata dan mengganti boundary GPU serta pembuatan mesh visual dengan mock. Pada jalur **roll/lean lama yang masih aktif**, deviasi skala maksimum terukur sekitar **0,0704%**, tetapi residual bahu mencapai **3,351 px**. Angka itu disimpan di `TURN_WITH_EXISTING_ROLL`; bukan bukti visual atau performa perangkat. Residual ini tetap masukan untuk Plan 05 dan pemisahan roll dari yaw di Plan 06. Tes juga memeriksa penolakan belokan 70°, hold yang kedaluwarsa, recovery, confidence invalid, panjang ruas, dan hem tanpa pergeseran anchors.

**Plan 03–04 selesai untuk implementasi dan regresi sintetis; Fase 2 tetap parsial.** Plan 05 menilai jangkar pada pipeline aktual, Plan 06 menangani roll/lengan, dan Plan 07 mengumpulkan bukti akhir untuk QA. Skala stabil pada fixture tidak berarti ukuran atau fit kain sudah akurat.

## Batas produk

Cakupan tracking adalah satu orang, pose frontal dan belokan kecil. Full side/back, akurasi ukuran, fit kain realistis, dan penghilangan lengkap pakaian awal membutuhkan bukti terpisah. FOV 55° adalah asumsi runtime; intrinsik webcam INBook belum terkalibrasi. Skeleton dengan urutan parent-first dan panjang ruas yang benar tetap menjadi baseline regresi setiap fase.

Target akhirnya adalah garment virtual yang tampak dikenakan dan menutupi pakaian awal pada kondisi yang didukung. Status saat ini tetap **live 3D garment preview**, dengan batas visual dan perangkat yang harus dinyatakan bersama hasil QA.
