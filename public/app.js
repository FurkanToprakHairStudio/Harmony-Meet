/*
 * Harmony Meet - Istemci mantigi (app.js)
 * Tum istemci kodu bu tek dosyada:
 *   oturum (giris/kayit/profil) -> ana sayfa -> gorusme odasi
 *   WebRTC mesh + Socket.IO sinyallesme, sohbet, arac cubugu.
 * HTML ve CSS baska dosyalarda; burada sadece davranis var.
 */
(function () {
  'use strict';

  // -------------------- Kisayollar ve durum --------------------

  function el(id) { return document.getElementById(id); }

  // Izler sadece ?debug=1 ile acilir; normal kullanimda konsol temiz kalir
  var AYIKLAMA = (function () {
    try {
      return new URLSearchParams(location.search).get('debug') === '1';
    } catch (hata) {
      return false;
    }
  })();

  // Tarayici konsolundan akisi takip edebilmek icin kisa kayitlar
  function iz(mesaj, ek) {
    if (!AYIKLAMA) { return; }
    if (ek === undefined) {
      console.log('[HM] ' + mesaj);
    } else {
      console.log('[HM] ' + mesaj, ek);
    }
  }

  // Bazi alanlarin id'si HTML tarafinda degisebilir; ilk bulunani kullan
  function ilkOge(idListesi) {
    for (var i = 0; i < idListesi.length; i++) {
      var oge = document.getElementById(idListesi[i]);
      if (oge) { return oge; }
    }
    return null;
  }

  var TOKEN_ANAHTARI = 'hm_token';
  var EKRANLAR = ['authScreen', 'profileScreen', 'homeScreen', 'roomScreen'];

  // Oturum durumu
  var kullanici = null;              // { email, ad, foto ... }
  var authSekmesi = 'kayit';         // 'giris' | 'kayit' (varsayilan: kayit)
  var secilenFoto = null;            // profil ekraninda secilen dosya
  var bekleyenOda = '';              // ?room=KOD ile gelinmisse giris sonrasi girilecek oda

  // Gorusme durumu
  var socket = null;                 // Socket.IO baglantisi
  var yerelAkis = null;              // Kendi kamera + mikrofon akisimiz
  var kameraTrack = null;            // Ekran paylasimi bitince geri donecegimiz video track
  var ekranAkisi = null;             // Aktif ekran paylasimi akisi
  var baglantilar = new Map();       // socketId -> RTCPeerConnection
  var bekleyenAdaylar = new Map();   // socketId -> [ICE adaylari] (remote description gelmeden once)
  var teklifSahipleri = new Set();   // offer'i BIZ baslattigimiz esler (ICE yeniden baslatma hakki bizde)
  var iceYenilendi = new Set();      // ayni es icin ICE'i bir kez yeniden baslattik mi
  var adlar = new Map();             // socketId -> kullanici adi
  var avatarlar = new Map();         // socketId -> avatar linki (bilinen son deger)
  var iceAyari = { iceServers: [] }; // /api/ice'ten gelen sunucu listesi
  var odaKodu = '';
  var mikrofonAcik = true;
  var kameraAcik = true;
  var ekranPaylasiliyor = false;
  var toastZamanlayici = null;

  // -------------------- Genel arayuz yardimcilari --------------------

  // #toast'a metin yazip 3 saniye gosterir
  function bildir(mesaj) {
    var kutu = el('toast');
    if (!kutu) { return; }
    kutu.textContent = mesaj;
    kutu.classList.add('hm-toast-show');
    if (toastZamanlayici) { clearTimeout(toastZamanlayici); }
    toastZamanlayici = setTimeout(function () {
      kutu.classList.remove('hm-toast-show');
    }, 3000);
  }

  // Ekran gecisi: sadece hm-hidden sinifi ekle/cikar
  function ekranGoster(ekranId) {
    EKRANLAR.forEach(function (id) {
      var bolum = el(id);
      if (!bolum) { return; }
      bolum.classList.toggle('hm-hidden', id !== ekranId);
    });
  }

  // Butonun kapali/aktif gorunumunu ayarlar
  function butonIsaretle(buton, aktif) {
    if (!buton) { return; }
    buton.classList.toggle('hm-btn-active', !!aktif);
  }

  // Addan bas harf uretir (avatar yoksa kullanilir)
  function basHarf(ad) {
    var metin = (ad || '').trim();
    if (!metin) { return '?'; }
    return metin.charAt(0).toLocaleUpperCase('tr-TR');
  }

  // Hata alanina mesaj yazar
  function hataYaz(alanId, mesaj) {
    var alan = el(alanId);
    if (alan) { alan.textContent = mesaj || ''; }
  }

  // -------------------- Token ve sunucu istekleri --------------------

  function tokenAl() {
    try {
      return localStorage.getItem(TOKEN_ANAHTARI) || '';
    } catch (hata) {
      return '';
    }
  }

  function tokenKaydet(deger) {
    try {
      if (deger) { localStorage.setItem(TOKEN_ANAHTARI, deger); }
    } catch (hata) {
      console.warn('Token saklanamadi:', hata);
    }
  }

  function tokenSil() {
    try {
      localStorage.removeItem(TOKEN_ANAHTARI);
    } catch (hata) {
      console.warn('Token silinemedi:', hata);
    }
  }

  // Ortak istek yardimcisi: { tamam, kod, veri }
  // FormData gonderirken Content-Type'i tarayici koyar, biz elle koymuyoruz.
  function istek(yol, ayar) {
    ayar = ayar || {};
    var basliklar = {};
    var govde;

    if (ayar.govde instanceof FormData) {
      govde = ayar.govde;
    } else if (ayar.govde !== undefined) {
      basliklar['Content-Type'] = 'application/json';
      govde = JSON.stringify(ayar.govde);
    }

    if (ayar.yetki !== false) {
      var t = tokenAl();
      if (t) { basliklar['Authorization'] = 'Bearer ' + t; }
    }

    return fetch(yol, {
      method: ayar.yontem || 'GET',
      headers: basliklar,
      body: govde
    }).then(function (cevap) {
      return cevap.json().catch(function () { return {}; }).then(function (veri) {
        return { tamam: cevap.ok, kod: cevap.status, veri: veri || {} };
      });
    });
  }

  // Sunucudan gelen hata metnini cikarir
  function hataMetni(veri, varsayilan) {
    if (veri && (veri.hata || veri.mesaj || veri.error)) {
      return veri.hata || veri.mesaj || veri.error;
    }
    return varsayilan || 'Bir hata olustu.';
  }

  // Cevaptaki kullanici nesnesini cikarir
  function kullaniciCikar(veri) {
    if (!veri) { return null; }
    return veri.kullanici || veri.user || veri;
  }

  // -------------------- Oturum akisi --------------------

  // Kullaniciyi sakla ve profil durumuna gore ekran sec
  function oturumUygula(gelen) {
    kullanici = gelen || null;
    if (kullanici && (kullanici.ad || '').trim()) {
      anasayfayaGec();
    } else {
      profilEkraniniHazirla();
      ekranGoster('profileScreen');
    }
  }

  // Ana sayfa ust barini doldurup ekrani gosterir
  function anasayfayaGec() {
    ustBariDoldur();
    ekranGoster('homeScreen');

    // ?room=KOD ile gelindiyse otomatik odaya gir
    if (bekleyenOda) {
      var kod = bekleyenOda;
      bekleyenOda = '';
      var kutu = el('inputRoom');
      if (kutu) { kutu.value = kod; }
      odayaGir(kod);
    }
  }

  // Ust bardaki ad ve foto
  function ustBariDoldur() {
    var adAlani = el('barAd');
    var fotoAlani = el('barFoto');
    var ad = kullanici ? (kullanici.ad || '') : '';
    var foto = kullanici ? (kullanici.foto || '') : '';

    if (adAlani) { adAlani.textContent = ad; }
    // Profil bilgisi degistiyse katilimci listesindeki kendi satirimiz da guncellensin
    if (el('katilimciListesi') && el('katilimciListesi').children.length) {
      katilimcilariGuncelle();
    }
    if (!fotoAlani) { return; }

    // Fotoya karsilik gelen bas harf ogesi HTML'de varsa onu kullaniyoruz
    var harfAlani = ilkOge(['barHarf', 'barInitials', 'barFotoHarf']);

    if (foto) {
      fotoAlani.onerror = function () {
        // Link bozuksa bas harfe dus
        fotoAlani.onerror = null;
        basHarfeDus(fotoAlani, harfAlani, ad);
      };
      fotoAlani.src = foto;
      fotoAlani.style.display = '';
      if (harfAlani) { harfAlani.style.display = 'none'; }
    } else {
      basHarfeDus(fotoAlani, harfAlani, ad);
    }
  }

  // Foto yoksa: bas harf ogesi varsa onu goster, yoksa img'yi harf rozetine cevir
  function basHarfeDus(fotoAlani, harfAlani, ad) {
    if (harfAlani) {
      harfAlani.textContent = basHarf(ad);
      harfAlani.style.display = '';
      fotoAlani.removeAttribute('src');
      fotoAlani.style.display = 'none';
      return;
    }
    // Ek DOM uretmeden, mevcut img ogesinin icine bas harf cizimi koyuyoruz
    fotoAlani.style.display = '';
    fotoAlani.src = harfResmi(basHarf(ad));
  }

  // Bas harften kucuk bir SVG rozet uretir (data URI)
  function harfResmi(harf) {
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96">' +
      '<rect width="96" height="96" rx="48" fill="#5b6b8c"/>' +
      '<text x="50%" y="50%" dy=".35em" text-anchor="middle" ' +
      'font-family="Arial, sans-serif" font-size="44" fill="#ffffff">' + harf + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  // Acilista token kontrolu
  function oturumuKontrolEt() {
    if (!tokenAl()) {
      ekranGoster('authScreen');
      return;
    }

    istek('/api/ben')
      .then(function (sonuc) {
        if (sonuc.tamam) {
          oturumUygula(kullaniciCikar(sonuc.veri));
        } else if (sonuc.kod === 401) {
          tokenSil();
          kullanici = null;
          ekranGoster('authScreen');
        } else {
          bildir(hataMetni(sonuc.veri, 'Oturum bilgisi alinamadi.'));
          ekranGoster('authScreen');
        }
      })
      .catch(function () {
        bildir('Sunucuya ulasilamadi.');
        ekranGoster('authScreen');
      });
  }

  // --- Giris / kayit ekrani ---

  // Varsayilan sekme KAYIT; sadece 'giris' istendiginde giris moduna gecilir
  function sekmeSec(sekme) {
    authSekmesi = (sekme === 'giris') ? 'giris' : 'kayit';

    var tabGiris = el('tabGiris');
    var tabKayit = el('tabKayit');
    if (tabGiris) { tabGiris.classList.toggle('hm-tab-active', authSekmesi === 'giris'); }
    if (tabKayit) { tabKayit.classList.toggle('hm-tab-active', authSekmesi === 'kayit'); }

    // Ikinci sifre alani sadece kayit sekmesinde gorunur
    var sifre2Alan = el('sifre2Alan');
    if (sifre2Alan) { sifre2Alan.classList.toggle('hm-hidden', authSekmesi !== 'kayit'); }

    var btnAuth = el('btnAuth');
    if (btnAuth) { btnAuth.textContent = (authSekmesi === 'kayit') ? 'Kayit Ol' : 'Giris Yap'; }

    hataYaz('authHata', '');
  }

  // Giris/kayit alanlari (HTML'de farkli isimlendirilmis olabilir)
  function emailAlani() {
    return ilkOge(['inputEmail', 'inputMail', 'authEmail', 'email']);
  }

  function sifreAlani() {
    return ilkOge(['inputSifre', 'authSifre', 'sifre']);
  }

  function sifre2Girdisi() {
    var dogrudan = ilkOge(['inputSifre2', 'authSifre2', 'sifre2']);
    if (dogrudan) { return dogrudan; }
    var sarmal = el('sifre2Alan');
    return sarmal ? sarmal.querySelector('input') : null;
  }

  function authGonder() {
    var emailOge = emailAlani();
    var sifreOge = sifreAlani();
    var email = emailOge ? (emailOge.value || '').trim() : '';
    var sifre = sifreOge ? (sifreOge.value || '') : '';

    if (!email || !sifre) {
      hataYaz('authHata', 'E-posta ve sifre gerekli.');
      return;
    }

    if (authSekmesi === 'kayit') {
      var sifre2Oge = sifre2Girdisi();
      var sifre2 = sifre2Oge ? (sifre2Oge.value || '') : '';
      if (sifre !== sifre2) {
        hataYaz('authHata', 'Sifreler eslesmiyor');
        return;
      }
    }

    var yol = (authSekmesi === 'kayit') ? '/api/kayit' : '/api/giris';
    hataYaz('authHata', '');

    istek(yol, { yontem: 'POST', govde: { email: email, sifre: sifre }, yetki: false })
      .then(function (sonuc) {
        if (!sonuc.tamam || !sonuc.veri.token) {
          hataYaz('authHata', hataMetni(sonuc.veri, 'Islem basarisiz.'));
          return;
        }
        tokenKaydet(sonuc.veri.token);
        if (sifreOge) { sifreOge.value = ''; }
        var sifre2Oge2 = sifre2Girdisi();
        if (sifre2Oge2) { sifre2Oge2.value = ''; }
        oturumUygula(kullaniciCikar(sonuc.veri));
      })
      .catch(function () {
        hataYaz('authHata', 'Sunucuya ulasilamadi.');
      });
  }

  // --- Profil ekrani ---

  function profilEkraniniHazirla() {
    hataYaz('profilHata', '');
    var adAlani = el('inputAd');
    if (adAlani && kullanici && kullanici.ad) { adAlani.value = kullanici.ad; }

    var onizleme = el('fotoOnizleme');
    var yerTutucu = el('fotoPlaceholder');
    if (onizleme && kullanici && kullanici.foto) {
      onizleme.src = kullanici.foto;
      onizleme.style.display = '';
      if (yerTutucu) { yerTutucu.style.display = 'none'; }
    }
  }

  function profilKaydet() {
    var adAlani = el('inputAd');
    var ad = adAlani ? (adAlani.value || '').trim() : '';

    if (!ad) {
      hataYaz('profilHata', 'Gorunen ad gerekli');
      return;
    }

    var form = new FormData();
    form.append('ad', ad);
    if (secilenFoto) { form.append('foto', secilenFoto); }

    hataYaz('profilHata', '');
    // Content-Type basligini elle koymuyoruz; sinirlayiciyi tarayici ekler
    istek('/api/profil', { yontem: 'POST', govde: form })
      .then(function (sonuc) {
        if (!sonuc.tamam) {
          hataYaz('profilHata', hataMetni(sonuc.veri, 'Profil kaydedilemedi.'));
          return;
        }
        secilenFoto = null;
        kullanici = kullaniciCikar(sonuc.veri) || kullanici;
        anasayfayaGec();
      })
      .catch(function () {
        hataYaz('profilHata', 'Sunucuya ulasilamadi.');
      });
  }

  // --- Cikis ---

  function cikisYap() {
    tokenSil();
    kullanici = null;
    secilenFoto = null;
    bekleyenOda = '';

    var adAlani = el('inputAd');
    if (adAlani) { adAlani.value = ''; }
    var dosyaAlani = el('inputFoto');
    if (dosyaAlani) { dosyaAlani.value = ''; }
    var emailOge = emailAlani();
    if (emailOge) { emailOge.value = ''; }
    var sifreOge = sifreAlani();
    if (sifreOge) { sifreOge.value = ''; }

    // Cikista da varsayilan sekme kayit olsun
    sekmeSec('kayit');
    ekranGoster('authScreen');
  }

  // -------------------- Video kutucuklari --------------------

  // Izgaraya kutucuk ekler (zaten varsa mevcut olani gunceller)
  function kutucukEkle(socketId, ad, kendisiMi, avatarUrl) {
    var izgara = el('videoGrid');
    if (!izgara) { return null; }

    var kutuId = 'tile-' + socketId;
    var kutu = el(kutuId);

    if (!kutu) {
      kutu = document.createElement('div');
      kutu.className = 'hm-video-tile';
      kutu.id = kutuId;

      var video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      if (kendisiMi) {
        // Kendi sesimiz hoparlorden cikip mikrofona geri girerse yanki ve
        // takilma olur; yerel video HER ZAMAN sessiz ve sifir sesli
        video.muted = true;
        video.defaultMuted = true;
        video.volume = 0;
        video.setAttribute('muted', '');
      } else {
        // Uzak katilimcinin sesi duyulmali: muted olmamali
        video.muted = false;
        video.volume = 1;
      }

      var avatarKutusu = document.createElement('div');
      avatarKutusu.className = 'hm-tile-avatar';
      var resim = document.createElement('img');
      resim.alt = '';
      avatarKutusu.appendChild(resim);

      var harfler = document.createElement('div');
      harfler.className = 'hm-tile-initials';

      var isim = document.createElement('span');
      isim.className = 'hm-tile-name';

      kutu.appendChild(video);
      kutu.appendChild(avatarKutusu);
      kutu.appendChild(harfler);
      kutu.appendChild(isim);
      izgara.appendChild(kutu);
    }

    kutucukBilgiGuncelle(socketId, ad, avatarUrl);
    return kutu;
  }

  // Avatar dairesi ile bas harf dairesi CSS'te ayni yerde duruyor;
  // ust uste binmemeleri icin ayni anda sadece BIRI gorunur olmali.
  function kutucukAvatarGorunumu(kutu, avatarGoster) {
    if (!kutu) { return; }
    var avatarKutusu = kutu.querySelector('.hm-tile-avatar');
    var harfler = kutu.querySelector('.hm-tile-initials');
    if (avatarKutusu) { avatarKutusu.style.display = avatarGoster ? '' : 'none'; }
    if (harfler) { harfler.style.display = avatarGoster ? 'none' : ''; }
  }

  // Kutucuktaki ad, avatar ve bas harfi gunceller
  function kutucukBilgiGuncelle(socketId, ad, avatarUrl) {
    var kutu = el('tile-' + socketId);
    if (!kutu) { return; }

    var isim = kutu.querySelector('.hm-tile-name');
    var harfler = kutu.querySelector('.hm-tile-initials');
    var resim = kutu.querySelector('.hm-tile-avatar img');

    var gosterilecekAd = ad || 'Katilimci';
    // Ayni degerle DOM'a tekrar yazmayalim
    if (isim && isim.textContent !== gosterilecekAd) { isim.textContent = gosterilecekAd; }
    if (harfler && harfler.textContent !== basHarf(ad)) { harfler.textContent = basHarf(ad); }

    // Avatar bilgisi bu cagride gelmediyse daha once bilinen degeri koru
    var link = (avatarUrl === undefined || avatarUrl === null)
      ? (avatarlar.get(socketId) || '')
      : String(avatarUrl).trim();
    avatarlar.set(socketId, link);

    if (!resim) { return; }

    if (link) {
      // Ayni avatar zaten yuklenmisse tekrar indirmeye gerek yok
      if (resim.getAttribute('src') === link) {
        kutucukAvatarGorunumu(kutu, true);
        return;
      }
      // Link bozuksa avatari gizleyip bas harfe geri don
      resim.onerror = function () {
        resim.removeAttribute('src');
        avatarlar.set(socketId, '');
        kutucukAvatarGorunumu(kutu, false);
      };
      resim.onload = function () {
        kutucukAvatarGorunumu(kutu, true);
      };
      resim.style.display = '';
      resim.src = link;
      kutucukAvatarGorunumu(kutu, true);
    } else {
      // Avatar yoksa resmi gizle, bas harf gorunsun
      resim.onerror = null;
      resim.onload = null;
      resim.removeAttribute('src');
      resim.style.display = 'none';
      kutucukAvatarGorunumu(kutu, false);
    }
  }

  // -------------------- Katilimcilar paneli --------------------

  // Tek bir katilimci satirini uretir/gunceller
  function katilimciSatiri(satirId, ad, avatarUrl) {
    var liste = el('katilimciListesi');
    if (!liste) { return; }

    var satir = document.createElement('div');
    satir.className = 'hm-katilimci-satir';
    satir.id = 'kat-' + satirId;

    var foto = document.createElement('img');
    foto.className = 'hm-katilimci-foto';
    foto.alt = '';

    var harf = document.createElement('div');
    harf.className = 'hm-katilimci-harf';
    harf.textContent = basHarf(ad);

    var isim = document.createElement('span');
    isim.className = 'hm-katilimci-ad';
    isim.textContent = ad || 'Katilimci';

    if (avatarUrl) {
      // Foto varsa harfi gizle; yuklenemezse harfe geri don
      foto.onerror = function () {
        foto.removeAttribute('src');
        foto.style.display = 'none';
        harf.style.display = '';
      };
      foto.src = avatarUrl;
      foto.style.display = '';
      harf.style.display = 'none';
    } else {
      foto.style.display = 'none';
      harf.style.display = '';
    }

    satir.appendChild(foto);
    satir.appendChild(harf);
    satir.appendChild(isim);
    liste.appendChild(satir);
  }

  // Panelin tamamini odadaki katilimcilardan yeniden uretir (kendimiz dahil).
  // Ayni veriyle bos yere DOM uretmemek icin basit bir imza karsilastirmasi var.
  var sonKatilimciImzasi = null;

  function katilimcilariGuncelle() {
    var liste = el('katilimciListesi');
    if (!liste) { return; }

    var imza = [
      (kullanici && kullanici.ad) || '',
      (kullanici && kullanici.foto) || ''
    ].join('|');
    adlar.forEach(function (ad, id) {
      imza += '||' + id + '~' + (ad || '') + '~' + (avatarlar.get(id) || '');
    });
    if (imza === sonKatilimciImzasi) { return; }
    sonKatilimciImzasi = imza;

    liste.innerHTML = '';

    // Kendi satirimiz
    var kendiAd = (kullanici && kullanici.ad) ? kullanici.ad : 'Misafir';
    katilimciSatiri('local', kendiAd + ' (siz)', (kullanici && kullanici.foto) ? kullanici.foto : '');

    // Odadaki digerleri
    var sayi = 1;
    adlar.forEach(function (ad, id) {
      katilimciSatiri(id, ad, avatarlar.get(id) || '');
      sayi++;
    });

    // Panel basligindaki sayi
    var panel = el('panelKatilimcilar');
    var baslik = panel ? panel.querySelector('h3') : null;
    if (baslik) { baslik.textContent = 'Katilimcilar (' + sayi + ')'; }
  }

  // Kamera kapaliysa kutucuga hm-tile--camoff ekler, aciksa kaldirir
  function kutucukKameraDurumu(socketId, acikMi) {
    var kutu = el('tile-' + socketId);
    if (!kutu) { return; }
    kutu.classList.toggle('hm-tile--camoff', !acikMi);
  }

  // Kutucugu izgaradan kaldirir
  function kutucukKaldir(socketId) {
    var kutu = el('tile-' + socketId);
    if (kutu && kutu.parentNode) {
      kutu.parentNode.removeChild(kutu);
    }
  }

  // Bir kutucugun video ogesine akis baglar
  function kutucugaAkisBagla(socketId, akis) {
    var kutu = el('tile-' + socketId);
    if (!kutu) {
      console.warn('[HM] kutucuk yok, akis baglanamadi ->', socketId);
      return;
    }
    var video = kutu.querySelector('video');
    if (!video || video.srcObject === akis) { return; }

    video.srcObject = akis;
    iz('akis kutucuga baglandi -> ' + socketId + ', iz: ' + akis.getTracks().length);

    var oynat = video.play();
    if (oynat && typeof oynat.catch === 'function') {
      oynat.catch(function (hata) {
        // Tarayici sesli otomatik oynatmayi engelleyebilir; sessize alip tekrar dene
        console.warn('[HM] video.play() engellendi (' + socketId + '):', hata && hata.name);
        video.muted = true;
        var tekrar = video.play();
        if (tekrar && typeof tekrar.catch === 'function') {
          tekrar.catch(function (hata2) {
            console.error('[HM] video sessizken de oynatilamadi:', hata2);
          });
        }
        if (socketId !== 'local') { sesiAcmayiBekle(); }
      });
    }
  }

  // Otomatik oynatma engeli yuzunden sessize alinan uzak videolari
  // kullanicinin ilk tiklamasinda geri ac
  var sesBekleniyor = false;
  function sesiAcmayiBekle() {
    if (sesBekleniyor) { return; }
    sesBekleniyor = true;
    bildir('Sesi baslatmak icin ekrana bir kez tiklayin.');

    var acici = function () {
      document.removeEventListener('click', acici);
      sesBekleniyor = false;
      var izgara = el('videoGrid');
      if (!izgara) { return; }
      var videolar = izgara.querySelectorAll('.hm-video-tile:not(#tile-local) video');
      for (var i = 0; i < videolar.length; i++) {
        videolar[i].muted = false;
        var p = videolar[i].play();
        if (p && typeof p.catch === 'function') { p.catch(function () {}); }
      }
      iz('uzak videolarin sesi acildi');
    };
    document.addEventListener('click', acici);
  }

  // -------------------- WebRTC --------------------

  // ICE sunucularini sunucudan al (TURN destegi icin sart)
  function iceAyariniAl() {
    return fetch('/api/ice')
      .then(function (cevap) {
        if (!cevap.ok) { throw new Error('ICE sunuculari alinamadi'); }
        return cevap.json();
      })
      .then(function (veri) {
        if (veri && Array.isArray(veri.iceServers) && veri.iceServers.length) {
          iceAyari = { iceServers: veri.iceServers };
          var turnVar = veri.iceServers.some(function (s) {
            return /^turns?:/i.test(String(s && s.urls || ''));
          });
          iz('ICE sunuculari alindi: ' + veri.iceServers.length + ' (TURN: ' + (turnVar ? 'var' : 'YOK') + ')');
        } else {
          throw new Error('ICE listesi bos');
        }
      })
      .catch(function (hata) {
        // Sunucu cevap vermezse bos liste ile devam ediyoruz; ayni agda calisir
        console.warn('ICE ayari alinamadi:', hata);
        iceAyari = { iceServers: [] };
        bildir('ICE sunuculari alinamadi, baglanti sinirli olabilir.');
      });
  }

  // Sinyal mesaji gonder
  function sinyalGonder(hedefId, veri) {
    if (!socket) { return; }
    socket.emit('signal', { targetId: hedefId, data: veri });
  }

  // Tek bir video gondericisinin bit hizi/cozunurluk ayari.
  // Odada 3 kisiden fazla varsa (biz + 3) daha dusuk ayara geciyoruz.
  function videoGondericiAyarla(gonderici) {
    if (!gonderici || !gonderici.getParameters || !gonderici.setParameters) { return; }
    var kalabalik = (baglantilar.size + 1) > 3;

    try {
      var p = gonderici.getParameters();
      if (!p.encodings || !p.encodings.length) { p.encodings = [{}]; }

      p.encodings[0].maxBitrate = kalabalik ? 600000 : 1200000;
      p.encodings[0].maxFramerate = 30;
      if (kalabalik) {
        p.encodings[0].scaleResolutionDownBy = 2;
      } else {
        delete p.encodings[0].scaleResolutionDownBy;
      }
      p.degradationPreference = 'balanced';

      gonderici.setParameters(p);
    } catch (hata) {
      // Tarayici desteklemiyorsa sessizce gec
    }
  }

  // Katilimci sayisi degistiginde tum video gondericilerini yeniden ayarla
  function videoAyarlariniYenile() {
    try {
      baglantilar.forEach(function (pc) {
        var gonderici = pc.getSenders().find(function (s) {
          return s.track && s.track.kind === 'video';
        });
        if (gonderici) { videoGondericiAyarla(gonderici); }
      });
    } catch (hata) {
      // Ayar yenilenemezse gorusme akisi etkilenmesin
      console.warn('[HM] video ayarlari yenilenemedi:', hata);
    }
  }

  // Belirli bir kullanici icin baglanti olustur (yoksa)
  function baglantiAl(uzakId) {
    if (baglantilar.has(uzakId)) {
      return baglantilar.get(uzakId);
    }

    // Yerel medya hazir degilse hicbir iz eklenemez ve karsi taraf bos kalir
    if (!yerelAkis) {
      console.error('[HM] HATA: yerel akis hazir degil, baglanti kurulmuyor ->', uzakId);
      bildir('Kamera/mikrofon hazir degil, baglanti kurulamadi.');
      return null;
    }

    // iceCandidatePoolSize: aday toplama onden basliyor, baglanti hizlaniyor.
    // Tarayici bu ayari kabul etmezse eski (calisan) ayarla kuruyoruz.
    var pc;
    try {
      pc = new RTCPeerConnection({
        iceServers: iceAyari.iceServers,
        iceCandidatePoolSize: 4
      });
    } catch (ayarHatasi) {
      console.warn('[HM] iceCandidatePoolSize desteklenmedi, varsayilan ayarla devam:', ayarHatasi);
      pc = new RTCPeerConnection(iceAyari);
    }
    baglantilar.set(uzakId, pc);

    // Kendi track'lerimizi ekle
    var eklenen = 0;
    yerelAkis.getTracks().forEach(function (track) {
      try {
        var gonderici = pc.addTrack(track, yerelAkis);
        eklenen++;

        // Ses izinin bit hizini sabitle: dalgalanma/takilma azalir
        if (track.kind === 'audio' && gonderici && gonderici.getParameters) {
          try {
            var p = gonderici.getParameters();
            p.encodings = [{ maxBitrate: 64000 }];
            gonderici.setParameters(p);
          } catch (bitHatasi) {
            // Tarayici desteklemiyorsa sessizce gec
          }
        }

        // Video gonderiminin bit hizi/cozunurlugu
        if (track.kind === 'video') {
          videoGondericiAyarla(gonderici);
        }
      } catch (hata) {
        console.warn('[HM] Track eklenemedi:', hata);
      }
    });
    iz('pc olusturuldu -> ' + uzakId + ', eklenen yerel iz: ' + eklenen);

    // Yerel ICE adaylarini karsi tarafa yolla
    pc.onicecandidate = function (olay) {
      if (olay.candidate) {
        sinyalGonder(uzakId, { type: 'candidate', candidate: olay.candidate });
      } else {
        iz('ICE aday toplama bitti -> ' + uzakId);
      }
    };

    // Uzak akis geldiginde kutucuga bagla
    pc.ontrack = function (olay) {
      var akis = (olay.streams && olay.streams[0]) ? olay.streams[0] : new MediaStream([olay.track]);
      iz('ontrack <- ' + uzakId + ' (' + (olay.track ? olay.track.kind : '?') + ')');

      // Gecikmeyi dusur: destekleniyorsa alici jitter tamponunu kisalt
      try {
        if (olay.receiver && 'jitterBufferTarget' in olay.receiver) {
          olay.receiver.jitterBufferTarget = 100;
        }
      } catch (hata) {
        // Desteklenmiyorsa sessizce gec
      }

      kutucukEkle(uzakId, adlar.get(uzakId), false, avatarlar.get(uzakId));
      kutucugaAkisBagla(uzakId, akis);
    };

    pc.oniceconnectionstatechange = function () {
      iz('ICE durumu (' + uzakId + '): ' + pc.iceConnectionState);
    };

    // Baglanti durumu
    pc.onconnectionstatechange = function () {
      iz('baglanti durumu (' + uzakId + '): ' + pc.connectionState);

      if (pc.connectionState === 'failed') {
        // Once bir kez ICE'i yeniden baslatmayi dene (TURN'e gecis sansi);
        // teklifi biz baslattiysak yeniden teklif etme hakki bizde.
        if (teklifSahipleri.has(uzakId) && !iceYenilendi.has(uzakId)) {
          iceYenilendi.add(uzakId);
          iz('baglanti koptu, ICE yeniden baslatiliyor -> ' + uzakId);
          teklifGonder(uzakId, true);
          return;
        }
        // Karsi taraf teklif sahibiyse onun yeniden teklifini bekleyelim,
        // kutucugu hemen silmeyelim; ayrilma zaten user-left ile gelir.
        if (!teklifSahipleri.has(uzakId)) {
          iz('baglanti koptu, karsi tarafin yeniden teklifi bekleniyor -> ' + uzakId);
          return;
        }
        bildir((adlar.get(uzakId) || 'Katilimci') + ' ile baglanti kurulamadi.');
        baglantiKapat(uzakId);
      } else if (pc.connectionState === 'closed') {
        baglantiKapat(uzakId);
      }
    };

    return pc;
  }

  // Bir kullaniciya offer gonder (sadece biz odaya girerken mevcut olanlara)
  function teklifGonder(uzakId, iceYenidenBaslat) {
    var pc = baglantiAl(uzakId);
    if (!pc) { return Promise.resolve(); }

    // Teklifi biz baslattik: ICE yeniden baslatma hakki bizde
    teklifSahipleri.add(uzakId);

    return pc.createOffer(iceYenidenBaslat ? { iceRestart: true } : undefined)
      .then(function (teklif) { return pc.setLocalDescription(teklif); })
      .then(function () {
        sinyalGonder(uzakId, { type: 'offer', sdp: pc.localDescription.sdp });
        iz('offer gonderildi -> ' + uzakId + (iceYenidenBaslat ? ' (ICE yeniden)' : ''));
      })
      .catch(function (hata) {
        console.error('[HM] Teklif gonderilemedi:', hata);
        bildir('Baglanti teklifi gonderilemedi.');
      });
  }

  // Remote description geldikten sonra biriken adaylari isle
  function bekleyenAdaylariIsle(uzakId, pc) {
    var liste = bekleyenAdaylar.get(uzakId);
    if (!liste || !liste.length) { return; }
    liste.forEach(function (aday) {
      pc.addIceCandidate(new RTCIceCandidate(aday)).catch(function (hata) {
        console.warn('Bekleyen aday eklenemedi:', hata);
      });
    });
    bekleyenAdaylar.delete(uzakId);
  }

  // Gelen sinyal mesajlarini isle
  function sinyalIsle(fromId, veri) {
    if (!veri || !veri.type) { return; }

    try {
      if (veri.type === 'offer') {
        iz('offer alindi <- ' + fromId);
        var pcTeklif = baglantiAl(fromId);
        if (!pcTeklif) { return; }
        pcTeklif.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: veri.sdp }))
          .then(function () {
            bekleyenAdaylariIsle(fromId, pcTeklif);
            return pcTeklif.createAnswer();
          })
          .then(function (cevap) { return pcTeklif.setLocalDescription(cevap); })
          .then(function () {
            sinyalGonder(fromId, { type: 'answer', sdp: pcTeklif.localDescription.sdp });
            iz('answer gonderildi -> ' + fromId);
            // Karsi taraf yeni baglandi, guncel medya durumumuzu bilsin
            medyaDurumuBildir();
          })
          .catch(function (hata) {
            console.error('Teklif islenemedi:', hata);
            bildir('Gelen baglanti teklifi islenemedi.');
          });

      } else if (veri.type === 'answer') {
        iz('answer alindi <- ' + fromId);
        var pcCevap = baglantilar.get(fromId);
        if (!pcCevap) {
          console.warn('[HM] answer geldi ama pc yok ->', fromId);
          return;
        }
        pcCevap.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: veri.sdp }))
          .then(function () { bekleyenAdaylariIsle(fromId, pcCevap); })
          .catch(function (hata) { console.error('[HM] Cevap islenemedi:', hata); });

      } else if (veri.type === 'candidate') {
        var pcAday = baglantilar.get(fromId);
        if (!veri.candidate) { return; }
        // Henuz remote description yoksa adayi sakla
        if (!pcAday || !pcAday.remoteDescription || !pcAday.remoteDescription.type) {
          if (!bekleyenAdaylar.has(fromId)) {
            bekleyenAdaylar.set(fromId, []);
            iz('ICE adaylari kuyruga aliniyor <- ' + fromId);
          }
          bekleyenAdaylar.get(fromId).push(veri.candidate);
          return;
        }
        pcAday.addIceCandidate(new RTCIceCandidate(veri.candidate)).catch(function (hata) {
          console.warn('[HM] Aday eklenemedi:', hata);
        });
      }
    } catch (hata) {
      console.error('Sinyal islenirken hata:', hata);
    }
  }

  // Tek bir baglantiyi kapat ve kutucugunu kaldir
  function baglantiKapat(uzakId) {
    var pc = baglantilar.get(uzakId);
    if (pc) {
      try {
        pc.onicecandidate = null;
        pc.ontrack = null;
        pc.onconnectionstatechange = null;
        pc.close();
      } catch (hata) {
        console.warn('Baglanti kapatilamadi:', hata);
      }
      baglantilar.delete(uzakId);
    }
    bekleyenAdaylar.delete(uzakId);
    adlar.delete(uzakId);
    avatarlar.delete(uzakId);
    teklifSahipleri.delete(uzakId);
    iceYenilendi.delete(uzakId);
    kutucukKaldir(uzakId);
  }

  // Tum baglantilari ve yerel akisi kapat
  function hepsiniKapat() {
    baglantilar.forEach(function (pc, id) { baglantiKapat(id); });
    baglantilar.clear();
    bekleyenAdaylar.clear();
    adlar.clear();
    avatarlar.clear();
    teklifSahipleri.clear();
    iceYenilendi.clear();

    if (ekranAkisi) {
      ekranAkisi.getTracks().forEach(function (t) { t.stop(); });
      ekranAkisi = null;
    }
    if (yerelAkis) {
      yerelAkis.getTracks().forEach(function (t) { t.stop(); });
      yerelAkis = null;
    }
    kameraTrack = null;

    var izgara = el('videoGrid');
    if (izgara) { izgara.innerHTML = ''; }
  }

  // -------------------- Medya durumu paylasimi --------------------

  // Kendi kamera/mikrofon durumumuzu odaya bildir
  function medyaDurumuBildir() {
    if (!socket) { return; }
    try {
      socket.emit('media-state', { cam: kameraAcik, mic: mikrofonAcik });
    } catch (hata) {
      console.warn('Medya durumu gonderilemedi:', hata);
    }
  }

  // -------------------- Sohbet --------------------

  function mesajEkle(ad, metin, kendiMi) {
    var alan = el('chatMessages');
    if (!alan) { return; }

    var satir = document.createElement('div');
    satir.className = 'hm-chat-msg' + (kendiMi ? ' hm-chat-msg--own' : '');
    satir.textContent = (ad ? ad + ': ' : '') + metin;
    alan.appendChild(satir);
    alan.scrollTop = alan.scrollHeight;
  }

  function mesajGonder() {
    var girdi = el('chatInput');
    if (!girdi) {
      console.warn('[HM] chatInput bulunamadi, mesaj gonderilemedi.');
      return;
    }
    if (!socket || !socket.connected) {
      console.warn('[HM] soket bagli degil, mesaj gonderilemedi.');
      bildir('Baglanti yok, mesaj gonderilemedi.');
      return;
    }
    var metin = (girdi.value || '').trim();
    if (!metin) { return; }

    socket.emit('chat-message', { text: metin });
    iz('chat-message gonderildi (oda: ' + odaKodu + ')');
    girdi.value = '';
  }

  // -------------------- Oda islemleri --------------------

  // Oda kodunu tek bicime indirger. Iki taraf ayni odaya girsin diye
  // TUM yollarda (btnCreate, btnJoin, ?room=) ayni normalizasyon kullanilir:
  //  - tam link yapistirilirsa ?room= parametresi ya da son yol parcasi alinir
  //  - bastaki/sondaki bosluklar atilir, kucuk harfe cevrilir
  //  - kod disi karakterler (gorunmez karakter, nokta, tirnak...) temizlenir
  function odaKoduNormalize(girdi) {
    var metin = String(girdi || '').trim();
    if (!metin) { return ''; }

    var eslesme = metin.match(/[?&]room=([^&#\s]+)/i);
    if (eslesme) {
      try {
        metin = decodeURIComponent(eslesme[1]);
      } catch (hata) {
        metin = eslesme[1];
      }
    } else if (metin.indexOf('/') !== -1) {
      // Link yapistirilmis ama ?room= yok: son yol parcasini kod kabul et
      metin = metin.split('?')[0].split('#')[0];
      var parcalar = metin.split('/').filter(function (p) { return p !== ''; });
      metin = parcalar.length ? parcalar[parcalar.length - 1] : '';
    }

    return metin.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  }

  // Rastgele 8 karakterlik oda kodu
  function kodUret() {
    var karakterler = 'abcdefghijkmnpqrstuvwxyz23456789';
    var kod = '';
    for (var i = 0; i < 8; i++) {
      kod += karakterler.charAt(Math.floor(Math.random() * karakterler.length));
    }
    return kod;
  }

  // Oda kodunu iceren tam link
  function odaLinki() {
    return location.origin + location.pathname + '?room=' + encodeURIComponent(odaKodu);
  }

  // Adres cubuguna ?room=KOD yaz
  function adresiGuncelle() {
    try {
      history.replaceState(null, '', '?room=' + encodeURIComponent(odaKodu));
    } catch (hata) {
      console.warn('Adres guncellenemedi:', hata);
    }
  }

  // Socket.IO olaylarini bagla
  function soketiBagla() {
    iz('soket baglantisi aciliyor -> ' + location.origin);
    // forceNew: io() ayni sayfada ikinci cagrildiginda onceki (kapatilmis)
    // soketi geri verip yeniden acmayabilir; o zaman "connect" hic tetiklenmez
    // ve join-room gonderilmez. Her katilimda taze baglanti aciyoruz.
    socket = io({ forceNew: true });

    function odayaKatilGonder() {
      var payload = {
        roomId: odaKodu,
        userName: (kullanici && kullanici.ad) ? kullanici.ad : 'Misafir',
        avatarUrl: (kullanici && kullanici.foto) ? kullanici.foto : ''
      };
      socket.emit('join-room', payload);
      iz('join-room gonderildi', payload);
      medyaDurumuBildir();
    }

    socket.on('connect', function () {
      iz('soket BAGLANDI, socket.id = ' + socket.id);
      odayaKatilGonder();
    });

    // Soket bu satira gelmeden once baglanmis olabilir; o durumda "connect"
    // artik tetiklenmez, join-room'u hemen gonderiyoruz.
    if (socket.connected) {
      iz('soket zaten bagliydi, join-room hemen gonderiliyor.');
      odayaKatilGonder();
    }

    // Odada zaten bulunanlar: teklifi BIZ gonderiyoruz
    socket.on('room-users', function (kullanicilar) {
      if (!Array.isArray(kullanicilar)) {
        console.warn('[HM] room-users beklenen dizi degil:', kullanicilar);
        return;
      }
      iz('room-users alindi, mevcut kisi: ' + kullanicilar.length);
      kullanicilar.forEach(function (kisi) {
        if (!kisi || !kisi.id) { return; }
        adlar.set(kisi.id, kisi.name);
        kutucukEkle(kisi.id, kisi.name, false, kisi.avatarUrl);
        // Medya durumu "media-state" ile gelene kadar kamerayi acik varsayiyoruz
        if (typeof kisi.cam === 'boolean') { kutucukKameraDurumu(kisi.id, kisi.cam); }
        teklifGonder(kisi.id);
      });
      katilimcilariGuncelle();
      videoAyarlariniYenile();
    });

    // Sonradan gelen: teklifi O gonderecek, biz bekliyoruz (cift baglanti olmasin)
    socket.on('user-joined', function (kisi) {
      if (!kisi || !kisi.id) { return; }
      adlar.set(kisi.id, kisi.name);
      kutucukEkle(kisi.id, kisi.name, false, kisi.avatarUrl);
      iz('user-joined <- ' + kisi.id + ' (offer bekleniyor, biz gondermiyoruz)');
      katilimcilariGuncelle();
      videoAyarlariniYenile();
      bildir((kisi.name || 'Bir katilimci') + ' odaya katildi.');
      // Yeni gelen bizim mikrofon/kamera durumumuzu bilsin
      medyaDurumuBildir();
    });

    socket.on('signal', function (mesaj) {
      if (!mesaj || !mesaj.fromId) { return; }
      sinyalIsle(mesaj.fromId, mesaj.data);
    });

    // Baskasinin kamera/mikrofon durumu degisti
    socket.on('media-state', function (durum) {
      if (!durum || !durum.id) { return; }
      if (socket && durum.id === socket.id) { return; } // kendi yansimamiz
      kutucukKameraDurumu(durum.id, durum.cam !== false);
    });

    socket.on('chat-message', function (mesaj) {
      if (!mesaj) { return; }
      var kendiMi = !!(socket && mesaj.id === socket.id);
      iz('chat-message alindi <- ' + (mesaj.name || '?') + (kendiMi ? ' (kendi mesajim)' : ''));
      mesajEkle(mesaj.name, mesaj.text, kendiMi);
    });

    socket.on('user-left', function (kisi) {
      if (!kisi || !kisi.id) { return; }
      var ad = adlar.get(kisi.id) || 'Bir katilimci';
      baglantiKapat(kisi.id);
      katilimcilariGuncelle();
      videoAyarlariniYenile();
      bildir(ad + ' odadan ayrildi.');
    });

    socket.on('error-msg', function (mesaj) {
      var metin = (mesaj && mesaj.message) ? mesaj.message : 'Sunucu hatasi.';
      console.error('[HM] sunucu hatasi (odaya girilemedi):', metin);
      // Henuz hicbir es baglanti kurulmadiysa (orn. "Oda dolu") gorusme
      // ekraninda bos beklemeyelim; temizleyip ana sayfaya donelim.
      if (baglantilar.size === 0) {
        odadanAyril(true);
      }
      bildir(metin);
    });

    socket.on('disconnect', function (sebep) {
      // Kendi istegimizle kapattiysak (ayrilma/hata sonrasi) uyari gostermeyelim
      if (sebep === 'io client disconnect') { return; }
      bildir('Sunucu baglantisi koptu.');
    });

    socket.on('connect_error', function (hata) {
      console.error('[HM] soket baglanamadi:', hata && hata.message ? hata.message : hata);
      bildir('Sunucuya baglanilamadi.');
    });
  }

  // Video kisiti: bant genisligi sesi bogmasin diye makul sinirda
  var VIDEO_KISITI = {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30, max: 30 }
  };

  // Kamera/mikrofon alir. Once gurultu bastirmayi guclendiren tam kisit
  // setiyle dener; tarayici desteklemezse (voiceIsolation / sampleRate)
  // bunlar olmadan tekrar dener, boylece uygulama kirilmaz.
  function medyaAl() {
    var genisSes = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
      sampleRate: 48000,
      voiceIsolation: true
    };
    var temelSes = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1
    };

    function sesiRaporla(akis, etiket, kisit) {
      iz('ses kisitlari: ' + etiket + ' -> ' + JSON.stringify(kisit));
      var sesIzi = akis.getAudioTracks()[0];
      if (AYIKLAMA && sesIzi && sesIzi.getSettings) {
        try {
          console.log('[HM] gerceklesen ses ayarlari:', sesIzi.getSettings());
        } catch (hata) {
          // getSettings desteklenmiyorsa sessizce gec
        }
      }
      return akis;
    }

    return navigator.mediaDevices
      .getUserMedia({ audio: genisSes, video: VIDEO_KISITI })
      .then(function (akis) {
        return sesiRaporla(akis, 'genis (voiceIsolation + sampleRate)', genisSes);
      })
      .catch(function (hata) {
        // Izin reddi gibi durumlarda ikinci deneme anlamsiz, hatayi yukselt
        if (hata && (hata.name === 'NotAllowedError' || hata.name === 'NotFoundError' || hata.name === 'SecurityError')) {
          throw hata;
        }
        console.warn('[HM] genis ses kisitlari desteklenmedi (' + (hata && hata.name ? hata.name : hata) + '), temel sete dusuluyor.');
        return navigator.mediaDevices
          .getUserMedia({ audio: temelSes, video: VIDEO_KISITI })
          .then(function (akis) {
            return sesiRaporla(akis, 'temel (voiceIsolation/sampleRate yok)', temelSes);
          });
      });
  }

  // Odaya giris akisi (ad ve avatar artik profilden gelir)
  function odayaGir(kod) {
    // Profil verisi eksikse bile odaya girisi engellemiyoruz; ad yerine
    // "Misafir" gonderilir, boylece join-room her kosulda emit edilir.
    if (!kullanici || !(kullanici.ad || '').trim()) {
      console.warn('[HM] profil adi bos, "Misafir" olarak katiliniyor.');
      kullanici = kullanici || {};
      kullanici.ad = 'Misafir';
    }

    // Zaten bir odadaysak ikinci bir soket acmayalim (cift katilim hayalet
    // kullanici olusturur ve sinyallesmeyi bozar)
    if (socket && odaKodu) {
      console.warn('[HM] zaten bir odadasiniz, ikinci katilim yok sayildi.');
      return;
    }
    // Odada degiliz ama artik soket duruyorsa (basarisiz deneme) temizle
    if (socket) {
      try { socket.disconnect(); } catch (hata) { /* sessiz gec */ }
      socket = null;
    }

    // Tek huni: hangi yoldan gelirse gelsin kod burada normalize edilir
    var hamKod = kod;
    odaKodu = odaKoduNormalize(kod);
    if (!odaKodu) {
      console.warn('[HM] gecersiz oda kodu:', hamKod);
      bildir('Lutfen gecerli bir oda kodu girin.');
      return;
    }
    if (String(hamKod || '').trim() !== odaKodu) {
      iz('oda kodu duzeltildi: "' + String(hamKod || '').trim() + '" -> "' + odaKodu + '"');
    }

    // Kutudaki degeri de duzeltilmis haliyle gosterelim
    var kodKutusu = el('inputRoom');
    if (kodKutusu) { kodKutusu.value = odaKodu; }

    // Kamera/mikrofon sadece guvenli baglamda (https veya localhost) acilir.
    // Farkli agdaki kullanici duz http ile girerse medya hic alinamaz ve
    // karsi tarafa goruntu gitmez; bunu net soyleyelim.
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      console.error('[HM] navigator.mediaDevices yok. Guvenli baglam (HTTPS) gerekiyor. isSecureContext =', window.isSecureContext);
      bildir('Kamera icin guvenli baglanti gerekli (https veya localhost).');
      return;
    }

    iz('odaya giriliyor: ' + odaKodu);

    // Once ICE ayari, sonra kamera/mikrofon izni
    iceAyariniAl()
      .then(function () {
        return medyaAl();
      })
      .then(function (akis) {
        yerelAkis = akis;
        var videoTrackleri = akis.getVideoTracks();
        kameraTrack = videoTrackleri.length ? videoTrackleri[0] : null;
        // Kamera goruntusu hareket agirlikli: kodlayici buna gore ayarlansin
        try {
          if (kameraTrack) { kameraTrack.contentHint = 'motion'; }
        } catch (ipucuHatasi) {
          // Desteklenmiyorsa sessizce gec
        }
        iz('yerel akis hazir - video: ' + videoTrackleri.length + ', ses: ' + akis.getAudioTracks().length);

        // Kendi kutucugumuz
        kutucukEkle('local', (kullanici.ad || '') + ' (Sen)', true, kullanici.foto || '');
        kutucugaAkisBagla('local', akis);

        // Ekran ve adres bilgisi
        var etiket = el('roomLabel');
        if (etiket) { etiket.textContent = 'Oda: ' + odaKodu; }
        adresiGuncelle();
        ekranGoster('roomScreen');

        // Buton durumlarini sifirla
        mikrofonAcik = true;
        kameraAcik = true;
        ekranPaylasiliyor = false;
        butonIsaretle(el('btnMic'), false);
        butonIsaretle(el('btnCam'), false);
        butonIsaretle(el('btnShare'), false);
        kutucukKameraDurumu('local', true);
        katilimcilariGuncelle();
        bildir('Ayni cihazda iki pencere aciksa kulaklik kullanin, yoksa yanki olur.');

        soketiBagla();
      })
      .catch(function (hata) {
        console.error('Odaya girilemedi:', hata);
        if (hata && (hata.name === 'NotAllowedError' || hata.name === 'SecurityError')) {
          bildir('Kamera/mikrofon izni verilmedi.');
        } else if (hata && hata.name === 'NotFoundError') {
          bildir('Kamera veya mikrofon bulunamadi.');
        } else {
          bildir('Odaya girilemedi: ' + (hata && hata.message ? hata.message : 'bilinmeyen hata'));
        }
      });
  }

  // Odadan ayril, ana sayfaya don
  // bildirimYok=true ise "ayrildiniz" toast'i gosterilmez (hata mesaji ustune yazmasin)
  function odadanAyril(bildirimYok) {
    try {
      if (socket) {
        socket.emit('leave-room');
        socket.disconnect();
      }
    } catch (hata) {
      console.warn('Ayrilirken hata:', hata);
    }
    socket = null;

    hepsiniKapat();

    var sohbet = el('chatPanel');
    if (sohbet) { sohbet.classList.add('hm-hidden'); }
    butonIsaretle(el('btnChat'), false);
    var mesajlar = el('chatMessages');
    if (mesajlar) { mesajlar.innerHTML = ''; }

    katilimcilarPaneliKapat();
    var katListe = el('katilimciListesi');
    if (katListe) { katListe.innerHTML = ''; }
    sonKatilimciImzasi = null;

    odaKodu = '';
    try {
      history.replaceState(null, '', location.pathname);
    } catch (hata) {
      console.warn('Adres temizlenemedi:', hata);
    }

    ekranGoster('homeScreen');
    if (!bildirimYok) { bildir('Gorusmeden ayrildiniz.'); }
  }

  // -------------------- Aygit kontrolleri --------------------

  function mikrofonAcKapa() {
    if (!yerelAkis) { return; }
    mikrofonAcik = !mikrofonAcik;
    yerelAkis.getAudioTracks().forEach(function (t) { t.enabled = mikrofonAcik; });
    butonIsaretle(el('btnMic'), !mikrofonAcik); // kapaliyken isaretli
    medyaDurumuBildir();
    bildir(mikrofonAcik ? 'Mikrofon acildi.' : 'Mikrofon kapatildi.');
  }

  function kameraAcKapa() {
    if (!yerelAkis) { return; }
    kameraAcik = !kameraAcik;
    yerelAkis.getVideoTracks().forEach(function (t) { t.enabled = kameraAcik; });
    if (kameraTrack) { kameraTrack.enabled = kameraAcik; }
    butonIsaretle(el('btnCam'), !kameraAcik); // kapaliyken isaretli
    // Ekran paylasirken kendi kutucugumuzde paylasim goruntusu kalsin
    if (!ekranPaylasiliyor) { kutucukKameraDurumu('local', kameraAcik); }
    medyaDurumuBildir();
    bildir(kameraAcik ? 'Kamera acildi.' : 'Kamera kapatildi.');
  }

  // Tum baglantilardaki video gondericisini yeni track ile degistir
  function videoTrackDegistir(yeniTrack) {
    baglantilar.forEach(function (pc) {
      var gonderici = pc.getSenders().find(function (s) {
        return s.track && s.track.kind === 'video';
      });
      if (gonderici) {
        gonderici.replaceTrack(yeniTrack).catch(function (hata) {
          console.warn('Track degistirilemedi:', hata);
        });
      }
    });
  }

  // Kameraya geri don
  function kamerayaDon() {
    ekranPaylasiliyor = false;
    butonIsaretle(el('btnShare'), false);

    if (ekranAkisi) {
      ekranAkisi.getTracks().forEach(function (t) { t.stop(); });
      ekranAkisi = null;
    }

    // Kamera izine temiz donus: kamera yoksa gondericiyi bosalt
    kameraTrack = kameraTrack || (yerelAkis ? (yerelAkis.getVideoTracks()[0] || null) : null);
    if (kameraTrack) {
      kameraTrack.enabled = kameraAcik;
      videoTrackDegistir(kameraTrack);
      iz('ekran paylasimi bitti, kamera izine donuldu');
    } else {
      videoTrackDegistir(null);
      console.warn('[HM] kamera izi yok, video gondericisi bosaltildi.');
    }
    // Kendi onizlememizi de kamera akisina geri al
    if (yerelAkis) { kutucugaAkisBagla('local', yerelAkis); }
    kutucukKameraDurumu('local', kameraAcik);
    medyaDurumuBildir();
    bildir('Ekran paylasimi durduruldu.');
  }

  function ekranPaylas() {
    if (ekranPaylasiliyor) {
      kamerayaDon();
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      bildir('Tarayiciniz ekran paylasimini desteklemiyor.');
      return;
    }

    navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
      .then(function (akis) {
        ekranAkisi = akis;
        var paylasimTrack = akis.getVideoTracks()[0];
        if (!paylasimTrack) { throw new Error('Ekran goruntusu alinamadi'); }
        // Ekran paylasimi metin/detay agirlikli
        try {
          paylasimTrack.contentHint = 'detail';
        } catch (ipucuHatasi) {
          // Desteklenmiyorsa sessizce gec
        }

        ekranPaylasiliyor = true;
        butonIsaretle(el('btnShare'), true);
        videoTrackDegistir(paylasimTrack);

        // Kendi onizlememizde de paylasimi goster
        var onizleme = new MediaStream([paylasimTrack]);
        kutucugaAkisBagla('local', onizleme);
        kutucukKameraDurumu('local', true);

        // Paylasim sirasinda karsi taraf goruntu aliyor
        if (socket) {
          socket.emit('media-state', { cam: true, mic: mikrofonAcik });
        }

        // Tarayicinin "Paylasimi durdur" dugmesi
        paylasimTrack.onended = function () { kamerayaDon(); };
        bildir('Ekran paylasimi basladi.');
      })
      .catch(function (hata) {
        console.warn('Ekran paylasilamadi:', hata);
        if (hata && hata.name === 'NotAllowedError') {
          bildir('Ekran paylasimi iptal edildi.');
        } else {
          bildir('Ekran paylasilamadi.');
        }
      });
  }

  function sohbetAcKapa() {
    var panel = el('chatPanel');
    if (!panel) { return; }
    var acildi = panel.classList.toggle('hm-hidden') === false;
    butonIsaretle(el('btnChat'), acildi);
    // Ayni anda iki panel acik kalmasin
    if (acildi) { katilimcilarPaneliKapat(); }
    if (acildi && el('chatInput')) { el('chatInput').focus(); }
  }

  function katilimcilarPaneliKapat() {
    var panel = el('panelKatilimcilar');
    if (!panel) { return; }
    panel.classList.add('hm-hidden');
    butonIsaretle(el('btnMenu'), false);
  }

  function katilimcilarPaneliAcKapa() {
    var panel = el('panelKatilimcilar');
    if (!panel) { return; }
    var acildi = panel.classList.toggle('hm-hidden') === false;
    butonIsaretle(el('btnMenu'), acildi);

    if (acildi) {
      // Sohbet aciksa kapansin, liste guncel olsun
      var sohbet = el('chatPanel');
      if (sohbet) { sohbet.classList.add('hm-hidden'); }
      butonIsaretle(el('btnChat'), false);
      katilimcilariGuncelle();
    }
  }

  // Oda linkini panoya kopyala
  function linkiKopyala() {
    var link = odaLinki();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link)
        .then(function () { bildir('Oda linki kopyalandi.'); })
        .catch(function () { bildir('Link kopyalanamadi: ' + link); });
    } else {
      // Eski tarayicilar icin yedek yontem
      try {
        var gecici = document.createElement('textarea');
        gecici.value = link;
        document.body.appendChild(gecici);
        gecici.select();
        document.execCommand('copy');
        document.body.removeChild(gecici);
        bildir('Oda linki kopyalandi.');
      } catch (hata) {
        bildir('Link kopyalanamadi: ' + link);
      }
    }
  }

  // -------------------- Olaylari bagla --------------------

  function olaylariBagla() {
    // --- Giris / kayit ---
    var tabGiris = el('tabGiris');
    if (tabGiris) { tabGiris.addEventListener('click', function () { sekmeSec('giris'); }); }

    var tabKayit = el('tabKayit');
    if (tabKayit) { tabKayit.addEventListener('click', function () { sekmeSec('kayit'); }); }

    var btnAuth = el('btnAuth');
    if (btnAuth) { btnAuth.addEventListener('click', authGonder); }

    var sifreOge = sifreAlani();
    if (sifreOge) {
      sifreOge.addEventListener('keydown', function (olay) {
        if (olay.key === 'Enter') { authGonder(); }
      });
    }
    var sifre2Oge = sifre2Girdisi();
    if (sifre2Oge) {
      sifre2Oge.addEventListener('keydown', function (olay) {
        if (olay.key === 'Enter') { authGonder(); }
      });
    }

    // --- Profil ---
    var fotoSecici = el('fotoSecici');
    var inputFoto = el('inputFoto');
    if (fotoSecici && inputFoto) {
      fotoSecici.addEventListener('click', function () { inputFoto.click(); });
    }

    if (inputFoto) {
      inputFoto.addEventListener('change', function (olay) {
        var dosya = olay.target.files && olay.target.files[0];
        if (!dosya) { return; }
        secilenFoto = dosya;

        var okuyucu = new FileReader();
        okuyucu.onload = function () {
          var onizleme = el('fotoOnizleme');
          var yerTutucu = el('fotoPlaceholder');
          if (onizleme) {
            onizleme.src = okuyucu.result;
            onizleme.style.display = '';
          }
          if (yerTutucu) { yerTutucu.style.display = 'none'; }
        };
        okuyucu.onerror = function () {
          hataYaz('profilHata', 'Fotograf okunamadi.');
        };
        okuyucu.readAsDataURL(dosya);
      });
    }

    var btnProfilKaydet = el('btnProfilKaydet');
    if (btnProfilKaydet) { btnProfilKaydet.addEventListener('click', profilKaydet); }

    var inputAd = el('inputAd');
    if (inputAd) {
      inputAd.addEventListener('keydown', function (olay) {
        if (olay.key === 'Enter') { profilKaydet(); }
      });
    }

    // --- Ana sayfa ---
    var btnCikis = el('btnCikis');
    if (btnCikis) { btnCikis.addEventListener('click', cikisYap); }

    var inputRoom = el('inputRoom');

    var btnCreate = el('btnCreate');
    if (btnCreate) {
      btnCreate.addEventListener('click', function () {
        var kod = kodUret();
        if (inputRoom) { inputRoom.value = kod; }
        odayaGir(kod);
      });
    }

    var btnJoin = el('btnJoin');
    if (btnJoin) {
      btnJoin.addEventListener('click', function () {
        odayaGir(inputRoom ? inputRoom.value : '');
      });
    }

    if (inputRoom) {
      inputRoom.addEventListener('keydown', function (olay) {
        if (olay.key === 'Enter') { odayaGir(inputRoom.value); }
      });
    }

    // --- Gorusme ekrani ---
    var btnMic = el('btnMic');
    if (btnMic) { btnMic.addEventListener('click', mikrofonAcKapa); }

    var btnCam = el('btnCam');
    if (btnCam) { btnCam.addEventListener('click', kameraAcKapa); }

    var btnShare = el('btnShare');
    if (btnShare) { btnShare.addEventListener('click', ekranPaylas); }

    var btnChat = el('btnChat');
    if (btnChat) { btnChat.addEventListener('click', sohbetAcKapa); }

    var btnMenu = el('btnMenu');
    if (btnMenu) { btnMenu.addEventListener('click', katilimcilarPaneliAcKapa); }

    var btnPanelKapat = el('btnPanelKapat');
    if (btnPanelKapat) { btnPanelKapat.addEventListener('click', katilimcilarPaneliKapat); }

    // Not: olay nesnesi parametreye gecmesin diye sarmalayarak baglaniyoruz
    var btnLeave = el('btnLeave');
    if (btnLeave) { btnLeave.addEventListener('click', function () { odadanAyril(); }); }

    var btnCopyLink = el('btnCopyLink');
    if (btnCopyLink) { btnCopyLink.addEventListener('click', linkiKopyala); }

    var btnSendChat = el('btnSendChat');
    if (btnSendChat) { btnSendChat.addEventListener('click', mesajGonder); }

    var chatInput = el('chatInput');
    if (chatInput) {
      chatInput.addEventListener('keydown', function (olay) {
        if (olay.key === 'Enter') { mesajGonder(); }
      });
    }

    // Sekme kapanirken odadan duzgun cikalim
    window.addEventListener('beforeunload', function () {
      try {
        if (socket) { socket.emit('leave-room'); }
      } catch (hata) { /* sessiz gec */ }
    });
  }

  // -------------------- Baslangic --------------------

  function baslat() {
    olaylariBagla();
    sekmeSec('kayit'); // acilis varsayilani: kayit sekmesi (HTML ile ayni)

    // Adreste ?room=KOD varsa oturum tamamlaninca o odaya girecegiz
    try {
      var parametre = new URLSearchParams(location.search).get('room');
      if (parametre) {
        bekleyenOda = odaKoduNormalize(parametre);
        if (bekleyenOda) {
          iz('adresten oda kodu okundu: ' + bekleyenOda);
          var kutu = el('inputRoom');
          if (kutu) { kutu.value = bekleyenOda; }
        }
      }
    } catch (hata) {
      console.warn('Adres okunamadi:', hata);
    }

    if (typeof io === 'undefined') {
      bildir('Socket.IO yuklenemedi, sunucuyu kontrol edin.');
    }

    oturumuKontrolEt();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', baslat);
  } else {
    baslat();
  }
})();
