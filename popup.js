// Popup shown when the toolbar icon is clicked: about info and links.

const POPUP_TEXT = {
  ar: {
    name: 'زر تحميل سينمانا',
    description: 'حمّل الأفلام والترجمات مباشرة من سينمانا شبكتي.',
    howTitle: 'طريقة الاستخدام',
    step1: 'افتح فيلماً أو حلقة على سينمانا.',
    step2: 'شغّل الفيديو حتى يتم التقاط روابط التحميل.',
    step3: 'اضغط على "تحميل" أو "ترجمة" بجانب تفاصيل الفيديو.',
    tipTitle: 'اسم الملف غير صحيح؟',
    tipBody: 'برامج التحميل مثل Free Download Manager أو IDM قد تغيّر أسماء الملفات. إذا حدث ذلك، عطّلها من صفحة الإضافات.',
    privacy: 'سياسة الخصوصية',
    version: 'الإصدار'
  },
  en: {
    version: 'Version'
  }
};

(function initPopup() {
  const lang = /^ar\b/i.test(chrome.i18n.getUILanguage()) ? 'ar' : 'en';
  const text = POPUP_TEXT[lang];

  if (lang === 'ar') {
    document.documentElement.lang = 'ar';
    document.documentElement.dir = 'rtl';
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const value = text[el.dataset.i18n];
      if (value) el.textContent = value;
    });
  }

  document.getElementById('version').textContent =
    `${text.version} ${chrome.runtime.getManifest().version}`;
})();
