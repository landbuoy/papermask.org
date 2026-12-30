// Hangable works for the 3D gallery, listed in gallery/manifest.js.
(function (global) {
  function titleFromSrc(src) {
    var base = String(src).split("/").pop().replace(/\.[^.]+$/, "");
    return base.replace(/[_-]+/g, " ");
  }

  function catalog() {
    var list = global.PAPERMASK_GALLERY || [];
    return list.map(function (item) {
      var src = typeof item === "string" ? item : item && item.src;
      if (!src) return null;
      var kind = (item && item.kind) || (/\.(mp4|webm|mov)$/i.test(src) ? "video" : "image");
      return {
        kind: kind,
        src: src,
        title: (item && item.title) || titleFromSrc(src),
        w: item && item.w,
        h: item && item.h,
        sound: !!(item && item.sound)
      };
    }).filter(Boolean);
  }

  global.LandBuoyGalleryWorks = catalog;
})(window);
