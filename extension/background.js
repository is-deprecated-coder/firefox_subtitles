// 툴바 버튼을 누르면, 영상이 있는 프레임 중 가장 큰 곳에서 패널을 연다.
const probes = new Map(); // tabId → [{frameId, area}]

browser.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === "video-here" && sender.tab) {
    probes.get(sender.tab.id)?.push({ frameId: sender.frameId, area: msg.area });
  }
});

async function togglePanel(tab) {
  const found = [];
  probes.set(tab.id, found);
  try {
    await browser.tabs.sendMessage(tab.id, { type: "probe" });
  } catch {
    // 확장을 설치하기 전부터 열려 있던 탭, 또는 확장이 들어갈 수 없는 페이지
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  probes.delete(tab.id);

  // 이미 패널을 연 프레임이 있으면 그 프레임을 그대로 쓴다.
  found.sort((a, b) => b.area - a.area);
  const frameId = found.length ? found[0].frameId : 0;
  try {
    await browser.tabs.sendMessage(tab.id, { type: "toggle" }, { frameId });
  } catch (e) {
    console.warn("자막 패널을 열 수 없습니다. 페이지를 새로고침해 주세요.", e);
  }
}

browser.action.onClicked.addListener(togglePanel);
