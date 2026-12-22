const element = (id) => document.getElementById(id);

void window.setup.load().then(({ locale, texts, server, waiting }) => {
  const connect = element("connect");
  const error = element("error");
  const address = element("address");

  document.documentElement.lang = locale;
  element("title").textContent = waiting ? texts.waitingTitle : texts.setupTitle;
  element("hint").textContent = waiting ? texts.waitingHint : texts.setupHint;
  element("label").textContent = texts.address;
  connect.textContent = texts.connect;
  address.value = server ?? "";
  document.querySelector("main").hidden = false;
  if (!waiting) address.focus();

  element("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    connect.disabled = true;
    connect.textContent = texts.connecting;
    error.hidden = true;
    // null: connected, the web app replaces this page.
    const message = await window.setup.connect(address.value);
    connect.disabled = false;
    connect.textContent = texts.connect;
    error.textContent = message;
    error.hidden = message === null;
  });
});
