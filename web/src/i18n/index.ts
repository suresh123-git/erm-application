import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.json';

/**
 * i18n baseline (UFN-08). All visible text goes through t(); English is the source catalogue.
 * Further languages (Hindi first) are added as new JSON files with the same keys.
 * Interpolated values are escaped by React, so user-typed text is always rendered as text.
 */
void i18n.use(initReactI18next).init({
  resources: { en: { translation: en } },
  lng: 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  returnNull: false,
});

export default i18n;
