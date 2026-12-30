// Runs inside the page next to the clock. Filming only looks: nothing is submitted, no other
// window opens, no download starts, whatever the page's own scripts try.
(() => {
  const stop = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  window.addEventListener('submit', stop, true);
  HTMLFormElement.prototype.submit = function submit() {};
  HTMLFormElement.prototype.requestSubmit = function requestSubmit() {};
  window.open = () => null;
  window.print = () => {};
  const site = (host) => host.replace(/^www\./, '');
  window.__nsStopped = [];
  const vet = (event) => {
    const link = event.composedPath().find((node) => node instanceof Element && node.matches('a[href],area[href]'));
    if (!link) return;
    const target = new URL(link.href, document.baseURI);
    const web = target.protocol === 'http:' || target.protocol === 'https:';
    const elsewhere = !web || site(target.host) !== site(location.host);
    const newWindow = link.target && !['_self', '_top', '_parent'].includes(link.target);
    if (elsewhere || newWindow || link.hasAttribute('download')) { event.preventDefault(); window.__nsStopped.push(link.href.slice(0, 300)); }
  };
  window.addEventListener('click', vet, true);
  window.addEventListener('auxclick', stop, true);
  // A page that never scrolls but listens to the wheel is a page of its own kind. scout asks for this.
  const listen = EventTarget.prototype.addEventListener;
  window.__nsWheelListeners = 0;
  EventTarget.prototype.addEventListener = function addEventListener(type, ...rest) {
    if (type === 'wheel' || type === 'mousewheel') window.__nsWheelListeners++;
    return listen.call(this, type, ...rest);
  };
  const click = HTMLElement.prototype.click;
  HTMLElement.prototype.click = function guardedClick() {
    if (this instanceof HTMLInputElement && this.type === 'file') return;
    if (this instanceof HTMLAnchorElement && !this.isConnected) return;   // the usual way scripts start a download
    click.call(this);
  };
})();
