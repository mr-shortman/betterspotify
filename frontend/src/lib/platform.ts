type NavigatorInfo = Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints">;

export function isIos(nav: NavigatorInfo = navigator): boolean {
  if (/iPhone|iPad|iPod/.test(nav.userAgent)) return true;
  return nav.platform === "MacIntel" && nav.maxTouchPoints > 1;
}
