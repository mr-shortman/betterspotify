const element = (id) => document.getElementById(id);

void window.setup.load().then(({ locale, texts, server, waiting }) => {
  const connect = element("connect");
  const error = element("error");
  const address = element("address");
  // Waiting for the known server is no step; the web app shows the second one, the login.
  const submit = waiting ? texts.connect : texts.nextStep;

  document.documentElement.lang = locale;
  element("steps").hidden = waiting;
  element("step").textContent = texts.step;
  element("title").textContent = waiting ? texts.waitingTitle : texts.setupTitle;
  element("hint").textContent = waiting ? texts.waitingHint : texts.setupHint;
  element("label").textContent = texts.address;
  connect.textContent = submit;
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
    connect.textContent = submit;
    error.textContent = message;
    error.hidden = message === null;
  });
});
