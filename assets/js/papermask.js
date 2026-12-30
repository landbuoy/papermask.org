$(document).ready(function () {
  var LIME_HUE = 120;
  var LIME_HUE_MARGIN = 25;
  function isNearLime(hexTripletColor) {
    var n = parseInt(hexTripletColor.substring(1), 16);
    var r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d < 0.1) return false;
    var h;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = ((h * 60) + 360) % 360;
    return Math.abs(h - LIME_HUE) <= LIME_HUE_MARGIN;
  }
  function randomColor() {
    var color = Math.floor(Math.random() * 0x1000000).toString(16);
    return "#" + ("000000" + color).slice(-6);
  }
  function invertColor(hexTripletColor) {
    var color = (0xFFFFFF ^ parseInt(hexTripletColor.substring(1), 16)).toString(16);
    return "#" + ("000000" + color).slice(-6);
  }

  var c1 = randomColor();
  var limeText = isNearLime(c1) ? "#000000" : "lime";
  document.documentElement.style.setProperty("--lime-text", limeText);
  document.documentElement.style.setProperty("--lime-text-page", limeText);
  var c2 = invertColor(c1);
  $(".mainContainer").css("background-color", c1);
  $(".logoContainer").css("color", c2);
  window.galleryColors = { c1: c1, c2: c2 };
  document.documentElement.style.setProperty("--morph-start", c2);
  document.documentElement.style.setProperty("--page-bg", c1);

  function positionNav() {
    var bar = document.querySelector(".titleBar");
    var nav = document.querySelector(".nav");
    if (!bar || !nav) return;
    nav.style.top = Math.ceil(bar.getBoundingClientRect().bottom + 10) + "px";
  }
  positionNav();
  $(window).on("load resize orientationchange", positionNav);
});
