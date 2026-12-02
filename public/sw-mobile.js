// Unified Service Worker delegation: forward legacy /sw-mobile.js registrations to /sw.js
// so push, notificationclick, offline sync, FLUSH_OFFLINE_ORDERS, and CLEAR_AUTH_CACHE work consistently.
importScripts('/sw.js');
