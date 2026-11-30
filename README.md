# Tadbirga kirish

Talabalar tadbirlariga ro‘yxatdan o‘tish, shaxsiy QR-chipta olish va tadbirga kirishda tekshirish tizimi.

## PythonAnywhere’da internetga joylash

1. PythonAnywhere hisobingizga kiring va **Web → Add a new web app** ni tanlang.
2. **Manual configuration** ni tanlab, Python 3.12 yoki undan yangisini tanlang.
3. **Files** bo‘limida ZIP faylini `/home/USERNAME/tadbirga-kirish.zip` manziliga yuklang. Keyin Bash konsolida loyiha papkasini yaratib arxivni oching:

   ```bash
   mkdir -p /home/USERNAME/tadbirga-kirish
   unzip -o /home/USERNAME/tadbirga-kirish.zip -d /home/USERNAME/tadbirga-kirish
   ```

   `USERNAME` o‘rniga PythonAnywhere foydalanuvchi nomingizni yozing.
4. Bash konsolida virtual muhit yaratib, kutubxonalarni o‘rnating:

   ```bash
   mkvirtualenv --python=/usr/bin/python3.13 tadbir-env
   pip install -r /home/USERNAME/tadbirga-kirish/requirements.txt
   ```

   Web ilovadagi **Virtualenv** maydoniga `/home/USERNAME/.virtualenvs/tadbir-env` deb yozing.
5. Web bo‘limidagi **WSGI configuration file** ni ochib, ichidagi kodni ZIP ichidagi `pythonanywhere-wsgi.txt` faylidan ko‘chirib joylang. `YOUR_USERNAME`, maxfiy kalit va tashkilotchi ID qiymatlarini o‘zingiznikiga almashtiring:

   Maxfiy kalitni hech kimga yubormang yoki GitHub’ga joylamang. `ORGANIZER_STUDENT_ID` ga tashkilotchi bo‘ladigan akkauntning talaba ID raqamini yozing.
6. **Web** bo‘limida **Reload** ni bosing. PythonAnywhere ko‘rsatgan `https://USERNAME.pythonanywhere.com` havolasini boshqalarga yuboring.

`USERNAME` — PythonAnywhere hisobingiz nomi. Akkaunt ochish va tadbirlarga ro‘yxatdan o‘tish havola orqali ishlaydi. Kamera skaneri HTTPS’da ishlaydi; brauzer ruxsati kerak.

## Lokal ishga tushirish

```bash
py -m pip install -r requirements.txt
py app.py
```

Brauzerda `http://127.0.0.1:5000` ni oching.

## Imkoniyatlar

- Akkaunt yaratish va kirish
- Tadbirlar ro‘yxatini ko‘rish va ro‘yxatdan o‘tish
- QR-chipta berish, chiptani ko‘rish va ishtirokni bekor qilish
- Joy to‘lganda kutish ro‘yxatiga qo‘shish; bekor qilinganda navbatdagiga joy berish
- Tashkilotchi uchun tadbir yaratish, ro‘yxatlar va kelganlar statistikasini ko‘rish
- Kirishda QR-kodni skanerlash yoki tokenni qo‘lda tekshirish
- Bir martalik QR-token va PDF qatnashuv sertifikati

Ma’lumotlar `tickets.db` SQLite bazasida saqlanadi.
