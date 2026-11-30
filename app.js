let events = [];

const eventGrid = document.getElementById("eventGrid");
const ticketList = document.getElementById("ticketList");
const registrationDialog = document.getElementById("registrationDialog");
const ticketDialog = document.getElementById("ticketDialog");

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json", ...options.headers },
    ...options
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Xatolik yuz berdi");
  return data;
}

async function getTickets() {
  return api("/api/tickets");
}

function renderEvents(category = "Barchasi") {
  const filtered = category === "Barchasi" ? events : events.filter((event) => event.category === category);
  eventGrid.innerHTML = filtered.map((event) => `
    <article class="event-card">
      <div class="event-cover ${event.category === "Sport" ? "sport" : event.category === "Madaniyat" ? "culture" : "tech"}">
        <span class="category-badge">${event.category}</span>
        <span class="cover-label">${event.title}</span>
      </div>
      <div class="event-body">
        <span class="event-date">${event.date}</span>
        <h3>${event.title}</h3>
        <div class="event-meta">
          <span>📍 ${event.location}</span>
          <span>${event.capacity} o'rin</span>
        </div>
        <button class="secondary-button register-button" data-event-id="${event.id}">
          Ro'yxatdan o'tish
        </button>
      </div>
    </article>
  `).join("");
}

async function showView(view) {
  if (view === "tickets") {
    const account = await api("/api/me");
    if (!account.authenticated) {
      alert("Chiptalaringizni ko'rish uchun avval tizimga kiring.");
      accountDialog.showModal();
      return;
    }
  }
  if (view === "admin") {
    try {
      await api("/api/stats");
    } catch (error) {
      alert(error.message);
      if (error.message.includes("Tashkilotchi akkauntiga")) accountDialog.showModal();
      return;
    }
  }
  document.getElementById("heroSection").classList.toggle("hidden", view !== "events");
  document.getElementById("eventsSection").classList.toggle("hidden", view !== "events");
  document.getElementById("ticketsSection").classList.toggle("hidden", view !== "tickets");
  document.getElementById("adminSection").classList.toggle("hidden", view !== "admin");
  document.querySelectorAll(".nav-button").forEach((button) => button.classList.remove("active"));
  if (view === "events") document.getElementById("eventsTab").classList.add("active");
  if (view === "tickets") document.getElementById("myTicketsTab").classList.add("active");
  if (view === "tickets") renderTickets();
  if (view === "admin") renderStats();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function renderTickets() {
  const tickets = await getTickets();
  if (!tickets.length) {
    ticketList.innerHTML = `<div class="empty-state">Hozircha chiptalar yo'q.<br />Tadbirga ro'yxatdan o'ting.</div>`;
    return;
  }
  ticketList.innerHTML = tickets.map((ticket) => {
    const event = events.find((item) => item.id === ticket.eventId);
    const status = ticket.waitlisted
      ? "Kutish ro'yxati"
      : ticket.checkedIn
        ? "Kirdi"
        : "Faol";
    const actions = ticket.waitlisted
      ? ""
      : `<button class="secondary-button cancel-ticket" data-code="${ticket.code}" style="margin-top:8px">Bekor qilish</button>`;
    const certificate = ticket.checkedIn
      ? `<a class="secondary-button" href="/api/certificate/${ticket.code}" target="_blank" style="display:inline-block;margin-top:8px;text-decoration:none;text-align:center">Sertifikat</a>`
      : "";
    return `
      <article class="ticket-row">
        <div class="ticket-row-icon">TK</div>
        <div>
          <strong>${event?.title || "Tadbir"}</strong>
          <span>${event?.date || ""} • ${ticket.code}</span>
          ${actions}
          ${certificate}
        </div>
        <span class="status-pill">${status}</span>
      </article>
    `;
  }).join("");
}

async function renderStats() {
  const [stats, attendance] = await Promise.all([
    api("/api/stats"),
    api("/api/attendance")
  ]);
  document.getElementById("stats").innerHTML = `
    <div class="stat"><strong>${stats.eventCount}</strong><span>Tadbirlar</span></div>
    <div class="stat"><strong>${stats.ticketCount}</strong><span>Ro'yxatdan o'tganlar</span></div>
    <div class="stat"><strong>${stats.checkedInCount}</strong><span>Kirishlar</span></div>
  `;
  const attendanceList = document.getElementById("attendanceList");
  attendanceList.innerHTML = attendance.length
    ? attendance.map((ticket) => {
        return `<div class="attendance-row"><strong>${ticket.fullName}</strong><span>${ticket.eventTitle} • ${ticket.checkedIn ? "Kirdi" : "Kutilmoqda"}</span></div>`;
      }).join("")
    : `<div class="empty-state">Hali ro'yxatlar yo'q</div>`;
  await loadEventOptions();
}

async function loadEvents() {
  events = await api("/api/events");
  renderEvents();
}

async function loadEventOptions() {
  if (!events.length) events = await api("/api/events");
  const select = document.getElementById("reportEvent");
  if (!select) return;
  select.innerHTML = events.map((event) =>
    `<option value="${event.id}">${event.title}</option>`
  ).join("");
  if (events.length) await loadEventReport(events[0].id);
}

async function loadEventReport(eventId) {
  if (!eventId) return;
  const report = await api(`/api/event-report/${eventId}`);
  document.getElementById("eventReport").innerHTML = `
    <div class="stat"><strong>${report.registered}</strong><span>Ro'yxatdan o'tganlar</span></div>
    <div class="stat"><strong>${report.waitlisted}</strong><span>Kutilish ro'yxati</span></div>
    <div class="stat"><strong>${report.arrived}</strong><span>Kirgani</span></div>
  `;
}

async function openRegistration(eventId) {
  const account = await api("/api/me");
  if (!account.authenticated) {
    alert("Tadbirga yozilish uchun avval akkaunt yarating yoki tizimga kiring.");
    accountDialog.showModal();
    return;
  }
  const event = events.find((item) => item.id === eventId);
  document.getElementById("dialogEventName").textContent = event.title;
  document.getElementById("eventId").value = eventId;
  document.getElementById("fullName").value = account.fullName;
  document.getElementById("studentId").value = account.studentId;
  document.getElementById("email").value = account.email;
  registrationDialog.showModal();
}

document.getElementById("registrationForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const eventId = document.getElementById("eventId").value;
  const payload = { eventId };
  try {
    const ticket = await api("/api/tickets", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    registrationDialog.close();
    event.target.reset();
    showTicket(ticket);
  } catch (error) {
    alert(error.message);
  }
});

function showTicket(ticket) {
  document.getElementById("qrCode").innerHTML = "";
  document.getElementById("ticketCode").textContent = ticket.code;
  if (window.QRCode) {
    new QRCode(document.getElementById("qrCode"), {
      text: ticket.code,
      width: 180,
      height: 180,
      colorDark: "#17144f",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.H
    });
  }
  ticketDialog.showModal();
}

document.getElementById("closeTicketDialog").addEventListener("click", () => ticketDialog.close());
const accountDialog = document.getElementById("accountDialog");
const loginForm = document.getElementById("loginForm");
const registerForm = document.getElementById("registerForm");
let accountMode = "login";

async function refreshAccount() {
  try {
    const account = await api("/api/me");
    const button = document.getElementById("accountButton");
    if (account.authenticated) {
      button.textContent = account.fullName;
      button.dataset.loggedIn = "true";
    } else {
      button.textContent = "Kirish";
      button.dataset.loggedIn = "false";
    }
  } catch (error) {
    document.getElementById("accountButton").textContent = "Kirish";
  }
}

document.getElementById("accountButton").addEventListener("click", async () => {
  if (document.getElementById("accountButton").dataset.loggedIn === "true") {
    if (confirm("Hisobdan chiqasizmi?")) {
      await api("/api/logout", { method: "POST" });
      await refreshAccount();
    }
    return;
  }
  accountDialog.showModal();
});

document.getElementById("closeAccountDialog").addEventListener("click", () => accountDialog.close());

document.getElementById("switchAccountMode").addEventListener("click", () => {
  accountMode = accountMode === "login" ? "register" : "login";
  loginForm.classList.toggle("hidden", accountMode !== "login");
  registerForm.classList.toggle("hidden", accountMode !== "register");
  document.getElementById("accountEyebrow").textContent = accountMode === "login" ? "Tizimga kirish" : "Yangi akkaunt";
  document.getElementById("accountTitle").textContent = accountMode === "login" ? "Xush kelibsiz" : "Ro'yxatdan o'ting";
  document.getElementById("switchAccountMode").textContent = accountMode === "login" ? "Akkaunt yaratish" : "Akkaunt bor";
});

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/login", {
      method: "POST",
      body: JSON.stringify({
        identifier: document.getElementById("loginIdentifier").value,
        password: document.getElementById("loginPassword").value
      })
    });
    accountDialog.close();
    loginForm.reset();
    await refreshAccount();
  } catch (error) {
    alert(`${error.message}. Akkauntingiz hali yo'q bo'lsa, "Akkaunt yaratish" tugmasini bosing.`);
  }
});

registerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/register", {
      method: "POST",
      body: JSON.stringify({
        fullName: document.getElementById("registerFullName").value,
        studentId: document.getElementById("registerStudentId").value,
        email: document.getElementById("registerEmail").value,
        password: document.getElementById("registerPassword").value
      })
    });
    accountDialog.close();
    registerForm.reset();
    await refreshAccount();
  } catch (error) {
    alert(error.message);
  }
});

document.getElementById("exploreButton").addEventListener("click", () => document.getElementById("eventsSection").scrollIntoView({ behavior: "smooth" }));
document.getElementById("eventsTab").addEventListener("click", () => showView("events"));
document.getElementById("myTicketsTab").addEventListener("click", () => showView("tickets"));
document.getElementById("adminTab").addEventListener("click", () => showView("admin"));

document.getElementById("categoryFilters").addEventListener("click", (event) => {
  if (!event.target.matches(".filter")) return;
  document.querySelectorAll(".filter").forEach((button) => button.classList.remove("active"));
  event.target.classList.add("active");
  renderEvents(event.target.dataset.category);
});

document.getElementById("createEventForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/events", {
      method: "POST",
      body: JSON.stringify({
        title: document.getElementById("eventTitle").value,
        date: document.getElementById("eventDate").value,
        location: document.getElementById("eventLocation").value,
        category: document.getElementById("eventCategory").value,
        capacity: document.getElementById("eventCapacity").value
      })
    });
    event.target.reset();
    await loadEvents();
    renderStats();
  } catch (error) {
    alert(error.message);
  }
});

document.getElementById("reportEvent").addEventListener("change", (event) => {
  loadEventReport(event.target.value);
});

ticketList.addEventListener("click", async (event) => {
  const button = event.target.closest(".cancel-ticket");
  if (!button) return;
  if (!confirm("Ishtirokni bekor qilasizmi?")) return;
  try {
    await api(`/api/tickets/${encodeURIComponent(button.dataset.code)}/cancel`, {
      method: "POST"
    });
    await renderTickets();
  } catch (error) {
    alert(error.message);
  }
});

eventGrid.addEventListener("click", (event) => {
  const button = event.target.closest(".register-button");
  if (button) openRegistration(button.dataset.eventId);
});

async function checkTicket(code) {
  const normalized = code.trim().toUpperCase();
  const result = document.getElementById("scanResult");
  try {
    const ticket = await api("/api/checkin", {
      method: "POST",
      body: JSON.stringify({ code: normalized })
    });
    result.textContent = `✅ Kirish tasdiqlandi: ${ticket.fullName}`;
    result.style.color = "#21a675";
  } catch (error) {
    if (error.message.includes("oldin")) {
      result.textContent = "Avval ishlatilgan";
      result.style.color = "#b98926";
    } else if (error.message.includes("topilmadi") || error.message.includes("kod")) {
      result.textContent = "Yaroqsiz";
      result.style.color = "#c84b65";
    } else {
      result.textContent = `Yaroqsiz: ${error.message}`;
      result.style.color = "#c84b65";
    }
  }
  renderStats();
}

document.getElementById("manualCheckButton").addEventListener("click", () => {
  const code = document.getElementById("manualCode").value;
  if (code.trim()) checkTicket(code);
});

document.getElementById("manualCode").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    document.getElementById("manualCheckButton").click();
  }
});

document.getElementById("cameraButton").addEventListener("click", async () => {
  const video = document.getElementById("scannerVideo");
  const placeholder = document.getElementById("scanPlaceholder");
  if (!("BarcodeDetector" in window)) {
    placeholder.innerHTML = "<span class='scan-icon'>i</span>Bu brauzer kamerali QR-skanerni qo'llamaydi.<br />Kodni qo'lda kiriting.";
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    video.srcObject = stream;
    await video.play();
    video.style.display = "block";
    placeholder.style.display = "none";
    const detector = new BarcodeDetector({ formats: ["qr_code"] });
    let stopped = false;
    async function scan() {
      if (stopped || video.readyState < 2) {
        requestAnimationFrame(scan);
        return;
      }
      const codes = await detector.detect(video);
      if (codes.length) {
        stopped = true;
        stream.getTracks().forEach((track) => track.stop());
        checkTicket(codes[0].rawValue);
        video.style.display = "none";
        placeholder.style.display = "grid";
      } else {
        requestAnimationFrame(scan);
      }
    }
    scan();
  } catch (error) {
    document.getElementById("scanResult").textContent = "Kamera ruxsati berilmadi yoki mavjud emas.";
    document.getElementById("scanResult").style.color = "#c84b65";
  }
});

loadEvents();
refreshAccount();
