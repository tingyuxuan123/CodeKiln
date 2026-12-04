document.documentElement.lang = chrome.i18n.getUILanguage();
document.title = chrome.i18n.getMessage('helpHeading');
for (const element of document.querySelectorAll('[data-message]')) {
  element.textContent = chrome.i18n.getMessage(element.dataset.message);
}
