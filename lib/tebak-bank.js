/**
 * Bank soal untuk game tebak-tebakan non-kartu.
 *
 * Semua soal ditulis sendiri dan **tidak** memuat lirik atau sinopsis berhak
 * cipta secara verbatim: petunjuk lirik berupa deskripsi tema, petunjuk film
 * berupa sinopsis yang diparafrase. Jadi berkas ini aman ikut lisensi MIT.
 *
 * Bentuk satu soal:
 *   id      pengenal unik di dalam banknya (dipakai agar tidak diulang)
 *   clue    teks soal yang dikirim ke chat
 *   answer  jawaban resmi
 *   aliases ejaan lain yang tetap diterima (opsional)
 *   info    petunjuk kedua yang dikirim kalau pemain butuh bantuan (opsional)
 *
 * Bank dipakai oleh lib/tebak-quiz.js; menambah soal cukup menambah entri di
 * sini — tidak perlu menyentuh engine atau plugin.
 *
 * Contoh menambah soal:
 *   { id: 'pelangi', clue: 'Tentang ...', answer: 'Pelangi', aliases: [], info: 'Sheila On 7' }
 */

export const TEBAK_BANKS = {
  lirik: {
    key: 'lirik',
    label: 'TEBAK LAGU',
    emoji: '🎵',
    intro: 'Tebak *judul lagu* dari deskripsi liriknya.',
    questions: [
      {
        id: 'hati-hati-di-jalan',
        clue: 'Tentang dua orang yang berpisah baik-baik: bukan karena berhenti sayang, tapi karena jalan hidup mereka sudah berbeda.',
        answer: 'Hati-Hati di Jalan',
        info: 'Tulus • 2022',
      },
      {
        id: 'melukis-senja',
        clue: 'Tentang seseorang yang ingin menjadi tempat pulang dan mewarnai hari-hari beratmu, seperti langit saat senja.',
        answer: 'Melukis Senja',
        info: 'Budi Doremi • 2020',
      },
      {
        id: 'runtuh',
        clue: 'Tentang mengakui bahwa kita lelah dan boleh menangis, bukan terus berpura-pura kuat.',
        answer: 'Runtuh',
        info: 'Feby Putri & Fiersa Besari • 2021',
      },
      {
        id: 'komang',
        clue: 'Tentang perempuan sederhana dari Bali yang membuat penulisnya jatuh cinta sejak pandangan pertama.',
        answer: 'Komang',
        info: 'Raim Laode • 2023',
      },
      {
        id: 'bertaut',
        clue: 'Tentang ikatan ibu dan anak; tentang memeluk erat sebelum waktu memisahkan.',
        answer: 'Bertaut',
        info: 'Nadin Amizah • 2020',
      },
      {
        id: 'rayuan-perempuan-gila',
        clue: 'Monolog perempuan yang mencintai terlalu dalam sampai dianggap gila.',
        answer: 'Rayuan Perempuan Gila',
        info: 'Nadin Amizah • 2020',
      },
      {
        id: 'secukupnya',
        clue: 'Tentang menerima bahwa tidak semua hal harus dikejar — cukup.',
        answer: 'Secukupnya',
        info: 'Hindia • 2019',
      },
      {
        id: 'evaluasi',
        clue: 'Tentang gagal, kehilangan, dan tetap menulis lagu sebagai cara bertahan.',
        answer: 'Evaluasi',
        info: 'Hindia • 2019',
      },
      {
        id: 'akad',
        clue: 'Tentang janji menikah sederhana: bunga, doa, dan satu nama.',
        answer: 'Akad',
        info: 'Payung Teduh • 2017',
      },
      {
        id: 'bukti',
        clue: 'Tentang kesetiaan: cinta tidak cukup diucapkan, harus dibuktikan.',
        answer: 'Bukti',
        info: 'Virgoun • 2017',
      },
      {
        id: 'surat-cinta-untuk-starla',
        clue: 'Surat cinta untuk kekasih yang namanya ada di judul lagu ini.',
        answer: 'Surat Cinta untuk Starla',
        info: 'Virgoun • 2016',
      },
      {
        id: 'kesempurnaan-cinta',
        clue: 'Tentang cinta yang terasa sempurna walau sederhana.',
        answer: 'Kesempurnaan Cinta',
        info: 'Rizky Febian • 2015',
      },
      {
        id: 'cukup-tau',
        clue: 'Tentang hubungan tanpa status yang tak mau diperjelas.',
        answer: 'Cukup Tau',
        aliases: ['Cukup Tahu'],
        info: 'Rizky Febian • 2018',
      },
      {
        id: 'cinta-luar-biasa',
        clue: 'Tentang cinta yang luar biasa untuk seseorang yang biasa.',
        answer: 'Cinta Luar Biasa',
        info: 'Andmesh • 2019',
      },
      {
        id: 'sial',
        clue: 'Tentang cinta yang datang di waktu yang salah.',
        answer: 'Sial',
        info: 'Mahalini • 2023',
      },
      {
        id: 'bawa-dia-kembali',
        clue: 'Tentang memohon agar orang yang sudah pergi dibawa kembali.',
        answer: 'Bawa Dia Kembali',
        info: 'Mahalini • 2023',
      },
      {
        id: 'lathi',
        clue: 'Lagu elektronik campur Jawa dan Inggris tentang cinta beracun; judulnya berarti racun.',
        answer: 'Lathi',
        info: 'Weird Genius & Sara Fajira • 2020',
      },
      {
        id: 'cinta-ini-membunuhku',
        clue: 'Tentang cinta yang menyakitkan sampai terasa membunuh.',
        answer: 'Cinta Ini Membunuhku',
        info: "D'Masiv • 2008",
      },
      {
        id: 'jangan-menyerah',
        clue: 'Lagu penyemangat: bertahan, karena hari esok masih ada.',
        answer: 'Jangan Menyerah',
        info: "D'Masiv • 2010",
      },
      {
        id: 'separuh-aku',
        clue: 'Tentang kehilangan separuh diri setelah ditinggalkan.',
        answer: 'Separuh Aku',
        info: 'Noah • 2012',
      },
      {
        id: 'yang-terdalam',
        clue: 'Tentang melepas orang yang paling dicintai.',
        answer: 'Yang Terdalam',
        info: 'Peterpan • 2003',
      },
      {
        id: 'bintang-di-surga',
        clue: 'Tentang kehilangan dan harapan bisa bertemu lagi di tempat yang lebih baik.',
        answer: 'Bintang di Surga',
        info: 'Peterpan • 2004',
      },
      {
        id: 'sempurna',
        clue: 'Tentang seseorang yang membuat hidup terasa sempurna.',
        answer: 'Sempurna',
        info: 'Andra and The Backbone • 2007',
      },
      {
        id: 'rungkad',
        clue: 'Lagu koplo berbahasa Jawa tentang hancur karena ditinggal kekasih.',
        answer: 'Rungkad',
        info: 'Happy Asmara • 2022',
      },
      {
        id: 'ojo-dibandingke',
        clue: 'Lagu berbahasa Jawa: jangan membanding-bandingkan cinta seseorang dengan yang lain.',
        answer: 'Ojo Dibandingke',
        info: 'Farel Prayoga • 2022',
      },
      {
        id: 'tak-ingin-usai',
        clue: 'Tentang menolak perpisahan yang sudah di depan mata.',
        answer: 'Tak Ingin Usai',
        info: 'Keisya Levronka • 2022',
      },
    ],
  },

  film: {
    key: 'film',
    label: 'TEBAK FILM',
    emoji: '🎬',
    intro: 'Tebak *judul film* dari sinopsisnya.',
    questions: [
      {
        id: 'laskar-pelangi',
        clue: 'Sepuluh anak di Belitung berjuang tetap sekolah di SD Muhammadiyah yang hampir ditutup.',
        answer: 'Laskar Pelangi',
        info: '2008 • drama',
      },
      {
        id: 'ada-apa-dengan-cinta',
        clue: 'Siswi populer jatuh cinta pada seorang siswa lewat puisi di majalah dinding sekolah.',
        answer: 'Ada Apa dengan Cinta?',
        aliases: ['AADC'],
        info: '2002 • romansa',
      },
      {
        id: 'dilan-1990',
        clue: 'Milea pindah ke Bandung dan bertemu lelaki dengan motor serta surat-suratnya.',
        answer: 'Dilan 1990',
        info: '2018 • romansa',
      },
      {
        id: 'pengabdi-setan',
        clue: 'Setelah ibunya meninggal, anak-anak melihat sosok yang sama di dalam rumah.',
        answer: 'Pengabdi Setan',
        info: '2017 • horor',
      },
      {
        id: 'habibie-ainun',
        clue: 'Kisah cinta dan perjalanan seorang insinyur hingga menjadi presiden.',
        answer: 'Habibie & Ainun',
        info: '2012 • biografi',
      },
      {
        id: 'negeri-5-menara',
        clue: 'Enam santri di pondok Jawa Timur bermimpi menaklukkan berbagai benua.',
        answer: 'Negeri 5 Menara',
        info: '2012 • drama',
      },
      {
        id: 'serbuan-maut',
        clue: 'Tim khusus terjebak di sebuah gedung yang dikuasai gembong narkoba.',
        answer: 'Serbuan Maut',
        aliases: ['The Raid'],
        info: '2011 • aksi',
      },
      {
        id: 'titanic',
        clue: 'Kapal mewah menabrak gunung es; dua penumpang dari kelas berbeda jatuh cinta.',
        answer: 'Titanic',
        info: '1997 • romansa',
      },
      {
        id: 'inception',
        clue: 'Pencuri yang masuk ke mimpi orang lain untuk menanam sebuah ide.',
        answer: 'Inception',
        info: '2010 • sci-fi',
      },
      {
        id: 'interstellar',
        clue: 'Petani sekaligus pilot menembus lubang cacing untuk mencari rumah baru bagi manusia.',
        answer: 'Interstellar',
        info: '2014 • sci-fi',
      },
      {
        id: 'parasite',
        clue: 'Dua keluarga dari kelas sosial berbeda; bau rumah menjadi masalah besar.',
        answer: 'Parasite',
        info: '2019 • thriller',
      },
      {
        id: 'avengers-endgame',
        clue: 'Sekuel setelah setengah alam semesta lenyap; perjalanan waktu untuk memulihkan semuanya.',
        answer: 'Avengers: Endgame',
        aliases: ['Endgame'],
        info: '2019 • superhero',
      },
      {
        id: 'spirited-away',
        clue: 'Gadis kecil terjebak di dunia arwah dan bekerja di pemandian untuk menyelamatkan orang tuanya.',
        answer: 'Spirited Away',
        aliases: ['Sen to Chihiro'],
        info: '2001 • animasi',
      },
      {
        id: 'your-name',
        clue: 'Dua remaja bertukar tubuh dan berusaha menemukan satu sama lain.',
        answer: 'Your Name',
        aliases: ['Kimi no Na wa'],
        info: '2016 • animasi',
      },
      {
        id: 'dune',
        clue: 'Pewaris sebuah rumah bangsawan di planet gurun penghasil rempah.',
        answer: 'Dune',
        info: '2021 • sci-fi',
      },
      {
        id: 'joker',
        clue: 'Komika gagal di kota Gotham yang perlahan kehilangan kewarasan.',
        answer: 'Joker',
        info: '2019 • drama',
      },
      {
        id: 'coco',
        clue: 'Bocah yang ingin menjadi musisi masuk ke dunia orang mati.',
        answer: 'Coco',
        info: '2017 • animasi',
      },
      {
        id: 'ayat-ayat-cinta',
        clue: 'Mahasiswa Indonesia di Kairo menghadapi ujian cinta segitiga.',
        answer: 'Ayat-Ayat Cinta',
        aliases: ['AAC'],
        info: '2008 • romansa',
      },
      {
        id: 'petualangan-sherina',
        clue: 'Anak Jakarta pindah ke Bandung dan menemukan petualangan baru.',
        answer: 'Petualangan Sherina',
        info: '2000 • petualangan',
      },
      {
        id: '5-cm',
        clue: 'Lima sahabat bersumpah tidak bertemu selama tiga bulan sebelum mendaki puncak tertinggi Jawa.',
        answer: '5 cm',
        info: '2012 • drama',
      },
    ],
  },

  siapakahaku: {
    key: 'siapakahaku',
    label: 'SIAPAKAH AKU',
    emoji: '🕵️',
    intro: 'Tebak jawaban dari teka-tekinya.',
    questions: [
      {
        id: 'sisir',
        clue: 'Aku punya banyak gigi tapi tak bisa menggigit. Siapakah aku?',
        answer: 'Sisir',
      },
      {
        id: 'lubang',
        clue: 'Semakin banyak diambil, aku semakin besar. Siapakah aku?',
        answer: 'Lubang',
      },
      {
        id: 'masa-depan',
        clue: 'Aku selalu ada di depanmu, tapi tak pernah bisa kau lihat. Siapakah aku?',
        answer: 'Masa depan',
        aliases: ['Masa Depan'],
      },
      {
        id: 'janji',
        clue: 'Aku bisa dipatahkan tanpa pernah disentuh. Siapakah aku?',
        answer: 'Janji',
      },
      {
        id: 'peta',
        clue: 'Aku punya kota tanpa rumah, gunung tanpa batu, dan laut tanpa ikan. Siapakah aku?',
        answer: 'Peta',
      },
      {
        id: 'handuk',
        clue: 'Aku jadi basah justru saat mengeringkan. Siapakah aku?',
        answer: 'Handuk',
      },
      {
        id: 'jangkar',
        clue: 'Aku dibuang saat dibutuhkan dan diambil saat tak diperlukan. Siapakah aku?',
        answer: 'Jangkar',
      },
      {
        id: 'asap',
        clue: 'Aku bisa naik tinggi tanpa punya kaki. Siapakah aku?',
        answer: 'Asap',
      },
      {
        id: 'bayangan',
        clue: 'Aku mengikutimu ke mana pun, tapi tak bisa kau injak. Siapakah aku?',
        answer: 'Bayangan',
      },
      {
        id: 'gajah-mada',
        clue: 'Aku mahapatih Majapahit yang bersumpah tidak akan menikmati palapa sebelum Nusantara bersatu. Siapakah aku?',
        answer: 'Gajah Mada',
        info: 'Tokoh sejarah',
      },
      {
        id: 'wr-supratman',
        clue: 'Aku pencipta lagu kebangsaan Indonesia Raya. Siapakah aku?',
        answer: 'W.R. Supratman',
        aliases: ['WR Supratman', 'Wage Rudolf Supratman'],
        info: 'Tokoh sejarah',
      },
      {
        id: 'gatotkaca',
        clue: 'Aku tokoh wayang anak Bima yang bisa terbang dan dijuluki otot kawat tulang besi. Siapakah aku?',
        answer: 'Gatotkaca',
        info: 'Tokoh wayang',
      },
      {
        id: 'van-gogh',
        clue: 'Aku pelukis yang kehilangan sebagian pendengarannya dan melukis Starry Night. Siapakah aku?',
        answer: 'Vincent van Gogh',
        aliases: ['Van Gogh'],
        info: 'Tokoh dunia',
      },
      {
        id: 'sherlock-holmes',
        clue: 'Aku detektif fiksi yang tinggal di Baker Street 221B. Siapakah aku?',
        answer: 'Sherlock Holmes',
        info: 'Tokoh fiksi',
      },
      {
        id: 'naruto',
        clue: 'Aku ninja berjubah oranye yang bercita-cita menjadi Hokage. Siapakah aku?',
        answer: 'Naruto',
        aliases: ['Naruto Uzumaki'],
        info: 'Tokoh anime',
      },
      {
        id: 'luffy',
        clue: 'Aku kapten bajak laut berambut jerami yang mencari harta One Piece. Siapakah aku?',
        answer: 'Luffy',
        aliases: ['Monkey D. Luffy'],
        info: 'Tokoh anime',
      },
      {
        id: 'garfield',
        clue: 'Aku kucing oranye pemalas yang sangat suka lasagna. Siapakah aku?',
        answer: 'Garfield',
        info: 'Tokoh kartun',
      },
      {
        id: 'doraemon',
        clue: 'Aku robot kucing biru dari abad ke-22 dengan kantong ajaib. Siapakah aku?',
        answer: 'Doraemon',
        info: 'Tokoh kartun',
      },
      {
        id: 'spiderman',
        clue: 'Aku remaja yang digigit laba-laba dan berayun di kota New York. Siapakah aku?',
        answer: 'Spider-Man',
        aliases: ['Spiderman', 'Peter Parker'],
        info: 'Tokoh komik',
      },
      {
        id: 'monas',
        clue: 'Aku tugu di Jakarta dengan puncak berbentuk nyala api dan dilapisi emas. Siapakah aku?',
        answer: 'Monas',
        aliases: ['Monumen Nasional'],
        info: 'Bangunan',
      },
      {
        id: 'komodo',
        clue: 'Aku kadal raksasa endemik Nusa Tenggara yang bisa memangsa kerbau. Siapakah aku?',
        answer: 'Komodo',
        aliases: ['Komodo dragon'],
        info: 'Hewan',
      },
      {
        id: 'kupu-kupu',
        clue: 'Aku dulu berjalan lambat, lalu tidur dalam kepompong, dan terbang dengan sayap warna-warni. Siapakah aku?',
        answer: 'Kupu-kupu',
        info: 'Hewan',
      },
    ],
  },
};

/** Daftar kunci bank yang tersedia (dipakai `.tebaklist`). */
export const TEBAK_BANK_KEYS = Object.keys(TEBAK_BANKS);

/** Ambil satu bank; `null` kalau kuncinya tidak dikenal. */
export function getBank(key) {
  return TEBAK_BANKS[String(key || '').toLowerCase()] || null;
}

export default TEBAK_BANKS;
