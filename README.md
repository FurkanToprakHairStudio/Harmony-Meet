# Harmony Meet

Google Meet benzeri, tarayici uzerinden calisan goruntulu gorusme uygulamasi.
Ses ve goruntu WebRTC ile dogrudan kullanicilar arasinda akar; sunucu yalnizca
kullanicilari birbiriyle tanistiran sinyallesme gorevini ustlenir. Dogru
yapilandirildiginda farkli aglardaki kullanicilar birbirine baglanabilir.

Teknoloji: Node.js + Express + Socket.IO + WebRTC.

## Dosya yapisi

| Dosya | Gorevi |
| --- | --- |
| `server.js` | Sinyallesme sunucusu (Express + Socket.IO); oda yonetimi ve SDP/ICE mesajlarinin iletimi |
| `public/index.html` | Arayuz (lobi ekrani ve gorusme ekrani) |
| `public/style.css` | Tasarim / stiller |
| `public/app.js` | WebRTC istemcisi; kamera-mikrofon erisimi, peer baglantilari, medya akislari |
| `package.json` | Bagimliliklar ve calistirma komutlari |
| `.env.example` | Ortam degiskenleri sablonu (kopyalayip `.env` yapin) |

## Kurulum

Node.js 18 veya uzeri gereklidir.

```bash
npm install
cp .env.example .env    # Windows: copy .env.example .env
npm start
```

Ardindan tarayicidan acin:

```
http://localhost:3000
```

Gelistirme sirasinda dosya degisikliklerinde sunucuyu otomatik yeniden
baslatmak icin `npm run dev` kullanabilirsiniz.

## Farkli aglardan baglanti (TURN sunucusu)

Ayni yerel agdaki iki kullanici genellikle STUN ile dogrudan baglanir. Ancak
kullanicilar farkli aglardaysa (ev interneti, mobil veri, kurumsal ag), araya
giren NAT ve guvenlik duvarlari dogrudan baglantiyi cogu zaman engeller.
Bu durumda medyayi aktaran bir **TURN sunucusu** gerekir. TURN olmadan
"baglaniyor" ekraninda kalma veya siyah video sorunlari yasanir; ozellikle
simetrik NAT kullanan mobil operatorlerde baglanti neredeyse hic kurulmaz.

TURN bilgilerini `.env` dosyasina girin:

```
TURN_URL=turn:turn.ornek.com:3478
TURN_USER=kullanici
TURN_PASS=parola
```

Bu degerler bos birakilirsa uygulama yalnizca STUN ile calisir; ayni ag
disindaki baglantilar basarisiz olabilir.

### Kendi TURN sunucunuz (coturn)

Bir VPS uzerinde coturn kurmak en guvenilir yontemdir:

```bash
sudo apt install coturn
```

`/etc/turnserver.conf` icinde en az sunlar tanimlanmalidir:

```
listening-port=3478
fingerprint
lt-cred-mech
user=kullanici:parola
realm=ornek.com
external-ip=SUNUCU_GENEL_IP
```

Sunucunun guvenlik duvarinda 3478 portu (TCP ve UDP) ve aktarim icin kullanilan
UDP port araligi acik olmalidir. Ardindan servisi baslatin:

```bash
sudo systemctl enable --now coturn
```

### Ucretsiz / hazir TURN

Kendi sunucunuzu kurmak istemiyorsaniz TURN hizmeti veren saglayicilarin
(orn. Metered, Twilio, Cloudflare Calls) ucretsiz veya kullandikca ode
paketlerinden alacaginiz adres, kullanici adi ve parolayi ayni sekilde `.env`
dosyasina yazmaniz yeterlidir. Ucretsiz paketlerde aylik trafik siniri
bulundugunu unutmayin.

## HTTPS zorunlulugu

Tarayicilar kamera ve mikrofon erisimine (`getUserMedia`) yalnizca **guvenli
baglamda** izin verir. Bu yalnizca iki durumda saglanir:

- `http://localhost` uzerinden erisim (kendi bilgisayarinizda test)
- HTTPS uzerinden erisim (baska bir cihaz veya internet uzerinden)

Yani uygulamayi `http://192.168.1.20:3000` gibi bir adresle telefondan actiginizda
kamera acilmaz. Hizli test icin tunel araci kullanin:

```bash
# Cloudflare
cloudflared tunnel --url http://localhost:3000

# ngrok
ngrok http 3000
```

Bu komutlar size HTTPS bir adres verir; o adresi paylastiginizda kamera ve
mikrofon calisir. Kalici kullanimda uygulamayi bir alan adi ve SSL sertifikasi
ile (orn. Nginx + Let's Encrypt) yayina alin.

## Kullanim

1. Uygulamayi acin ve adinizi girin.
2. **Oda olustur** ile yeni bir gorusme baslatin.
3. Olusan oda linkini kopyalayip karsi tarafa gonderin.
4. Karsi taraf linki actiginda ayni odaya katilir; gorusme baslar.
5. Alt cubuktan mikrofonu ve kamerayi acip kapatabilir, gorusmeden ayrilabilirsiniz.

Ilk girste tarayici kamera ve mikrofon izni soracaktir; izin verilmezse
gorusme baslamaz.

## Bilinen sinirlar

- **Mesh yapisi:** Her katilimci diger her katilimciyla ayri bir baglanti kurar.
  Bu yapi sunucu maliyeti gerektirmez, ancak katilimci sayisi arttikca her
  kullanicinin yukleme bant genisligi ve islemci kullanimi hizla artar.
- **Oda basina 8 kisi:** Mesh yapisi nedeniyle pratik sinir oda basina yaklasik
  8 katilimcidir. Daha kalabalik gorusmeler icin SFU (orn. mediasoup, LiveKit)
  mimarisine gecis gerekir.
- Odalar bellekte tutulur; sunucu yeniden baslatildiginda acik odalar kaybolur.
- Kayit alma, ekran paylasimi ve sohbet gecmisi gibi ozellikler kapsam disidir.
