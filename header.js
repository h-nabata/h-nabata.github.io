function showDate() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1; // 月は0から始まるので1を足す
  const day = now.getDate();
  return `${year}/${month}/${day}`;
}

function showDayOfWeek() {
  const weeks = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const now = new Date();
  const weekdays = now.getDay();
  return weeks[weekdays];
}

function initHeader() {
  const todaysDate = document.getElementById("todaysdate");
  const dayOfWeek = document.getElementById("dayofweek");
  if (todaysDate) {
    todaysDate.textContent = showDate();
  }
  if (dayOfWeek) {
    dayOfWeek.textContent = showDayOfWeek();
  }
}

function setMenuOpen(menu, open) {
  menu.style.display = open ? "flex" : "none";
  document.querySelectorAll("[data-menu-target]").forEach((button) => {
    if (button.dataset.menuTarget === menu.id) {
      button.setAttribute("aria-expanded", String(open));
    }
  });
}

function toggleMenu(menuId) {
  const menu = menuId
    ? document.getElementById(menuId)
    : document.querySelector(".dropdown-menu");
  if (!menu) {
    return;
  }
  setMenuOpen(menu, menu.style.display !== "flex");
}

function closeMenus() {
  document.querySelectorAll(".dropdown-menu").forEach((menu) => {
    if (menu.style.display === "flex") {
      setMenuOpen(menu, false);
    }
  });
}

document.addEventListener("click", (event) => {
  const toggle = event.target.closest(".menu-icon[data-menu-target]");
  if (toggle) {
    toggleMenu(toggle.dataset.menuTarget);
    return;
  }
  if (event.target.closest(".dropdown-menu")) {
    return;
  }
  if (event.target.closest(".menu-icon")) {
    return;
  }
  closeMenus();
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const openMenus = [...document.querySelectorAll(".dropdown-menu")]
    .filter((menu) => menu.style.display === "flex");
  if (!openMenus.length) return;
  const activeMenu = openMenus.find((menu) => menu.contains(document.activeElement))
    || openMenus[openMenus.length - 1];
  const toggle = [...document.querySelectorAll("[data-menu-target]")]
    .find((button) => button.dataset.menuTarget === activeMenu.id);
  closeMenus();
  toggle?.focus();
  event.preventDefault();
});

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initHeader, { once: true });
} else {
  initHeader();
}
