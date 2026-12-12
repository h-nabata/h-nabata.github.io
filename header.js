function setMenuOpen(menu, open) {
  menu.style.display = open ? "flex" : "none";
  for (const button of document.querySelectorAll("[data-menu-target]")) {
    if (button.dataset.menuTarget === menu.id) button.setAttribute("aria-expanded", String(open));
  }
}

function closeMenus() {
  for (const menu of document.querySelectorAll(".header .dropdown-menu")) {
    if (menu.style.display === "flex") setMenuOpen(menu, false);
  }
}

function toggleMenu(menuId) {
  const menu = menuId ? document.getElementById(menuId) : document.querySelector(".header .dropdown-menu");
  if (!menu) return;
  const open = menu.style.display !== "flex";
  closeMenus();
  setMenuOpen(menu, open);
}

function initHeader() {
  const header = document.querySelector("body > .header");
  if (!header || header.dataset.ready) return;
  header.dataset.ready = "true";
  const now = new Date();
  const date = header.querySelector("#todaysdate");
  const day = header.querySelector("#dayofweek");
  if (date) date.textContent = [now.getFullYear(), now.getMonth() + 1, now.getDate()].join("/");
  if (day) day.textContent = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][now.getDay()];

  const main = document.querySelector("main");
  if (main && !document.querySelector(".citation-skip-link")) {
    const skip = document.createElement("a");
    main.id ||= "site-content";
    main.tabIndex = -1;
    skip.href = "#" + main.id;
    skip.className = "site-skip";
    skip.textContent = "本文へ移動";
    header.before(skip);
  }
  const pagePath = path => path.replace(/\/index\.html$/, "/");
  for (const link of header.querySelectorAll("#menu-main a")) {
    if (pagePath(link.pathname) === pagePath(location.pathname)) link.setAttribute("aria-current", "page");
  }
  // Use the article's own table of contents, including new sections added later.
  const sections = header.querySelector("#menu2");
  const toc = document.querySelectorAll(".note-toc a[href^='#']");
  if (sections && toc.length) sections.replaceChildren(...Array.from(toc, link => link.cloneNode(true)));

  document.addEventListener("click", event => {
    const toggle = event.target.closest(".menu-icon[data-menu-target]");
    if (toggle) {
      toggleMenu(toggle.dataset.menuTarget);
    } else if (!event.target.closest(".header .dropdown-menu") || event.target.closest("a")) {
      closeMenus();
    }
  });
  document.addEventListener("focusin", event => {
    if (!header.contains(event.target)) closeMenus();
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    const toggle = header.querySelector('[data-menu-target][aria-expanded="true"]');
    if (!toggle) return;
    closeMenus();
    toggle.focus({preventScroll:true});
    event.preventDefault();
  });
  window.addEventListener("pageshow", closeMenus);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initHeader, {once: true});
} else {
  initHeader();
}
