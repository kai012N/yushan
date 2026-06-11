# 落地執行指南 — 大型展場互動牆

> 目標讀者:第一次做實體互動裝置的人。
> 結論先講:**一面牆 = 顯示 + 感測 + 一台電腦 + 這個網頁引擎**,
> 入門等級用一台投影機加一顆 webcam 就能成立,先做小樣再放大。

## 一、系統全貌

```
[感測器] ──→ [橋接程式 Python] ──WebSocket──→ [瀏覽器全螢幕跑本引擎] ──→ [投影機/LED 牆]
 LiDAR /        讀感測資料,轉成                  index.html?ws=ws://...        4–8m 寬牆面
 深度攝影機/     presence / stroke / tap                                        + 喇叭
 webcam         三種 JSON 事件
```

引擎(本 repo)已完成;落地要補的只有「橋接程式」與硬體。

## 二、顯示端怎麼選

| 方案 | 適合 | 注意 | 概算(台幣) |
|------|------|------|------------|
| 單台雷射投影機(6000lm, WUXGA) | 4m 寬以內、可控光展間 | 環境光要暗;短焦鏡頭避免人影遮擋 | 8–20 萬(租:數千–2萬/週) |
| 雙投影機邊緣融接 | 6–10m 寬主牆 | 需融接軟體(NVIDIA Mosaic / 投影機內建) | ×2 + 校正工時 |
| LED 顯示牆(P2.5–P3.9) | 亮展間、長期展出 | 最貴但日光下可用;觸碰感受好 | 租賃約 1–3 萬/㎡/月 |

**展場勘查清單**:牆面尺寸與材質(白牆最佳)、環境照度(投影需 <100 lux)、
投影距離與吊點、電源位置(投影機+電腦+喇叭三路)、人流動線(投影避免逆光走位)。

## 三、感測端怎麼選(按互動類型)

### 1. 「走過」(presence)
- **入門**:一顆 webcam 俯拍互動區 + MediaPipe Pose / YOLO 人物偵測 → 輸出每人 x 位置。成本:攝影機 1–2 千
- **進階**:2D LiDAR(RPLidar S2 約 1.5–2 萬;Hokuyo UST-10LX 約 5–8 萬)貼牆面或地面水平掃描,精準、不受光線影響、無隱私疑慮
- **最簡**:紅外線斷光感應器數顆,只知道「第幾區有人」,也夠用

### 2. 「手勢作畫」(stroke)
- **入門**:webcam 正對互動區 + **MediaPipe Hands**(免費、CPU 可跑),追手腕/食指尖軌跡 → stroke 事件。1–3 公尺距離效果好
- **進階**:深度攝影機(Orbbec Femto Bolt 約 2.5 萬,Azure Kinect 後繼)骨架追蹤,多人同時、距離更遠、可區分「舉手」「揮臂」等姿勢

### 3. 「觸碰」(tap)
- **入門**:同上,以手勢短停頓或「指尖前推」判定
- **進階**:牆面紅外觸控框(大尺寸約 1–3 萬)或雷射雷達貼牆做虛擬觸控層,可做到真正多點觸牆

> 💡 建議組合(中型展):牆前 LiDAR 一顆管 presence + 深度攝影機一顆管 stroke/tap,
> 互不干擾,總感測成本約 4–10 萬。

## 四、橋接程式(唯一要新寫的程式,約 100 行)

Python 範例骨架(MediaPipe Hands → WebSocket):

```python
# pip install mediapipe opencv-python websockets
import asyncio, json, cv2, mediapipe as mp, websockets

async def main(ws):
    hands = mp.solutions.hands.Hands(max_num_hands=2)
    cap = cv2.VideoCapture(0)
    trail = []
    while True:
        ok, frame = cap.read()
        res = hands.process(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
        if res.multi_hand_landmarks:
            tip = res.multi_hand_landmarks[0].landmark[8]  # 食指尖
            trail.append({"x": tip.x, "y": tip.y})
            await ws.send(json.dumps({"type": "presence", "x": tip.x, "y": tip.y}))
        elif trail:
            if len(trail) > 6:
                await ws.send(json.dumps({"type": "stroke", "points": trail}))
            else:
                await ws.send(json.dumps({"type": "tap", **trail[-1]}))
            trail = []
        await asyncio.sleep(1 / 30)

async def server():
    async with websockets.serve(main, "localhost", 9000):
        await asyncio.Future()

asyncio.run(server())
```

瀏覽器開 `index.html?ws=ws://localhost:9000` 即接上。
**校正**:感測座標 → 牆面座標需做一次四點對應(homography),
現場用四個角落點一輪即可,把矩陣存設定檔。

## 五、電腦與聲音

- 電腦:一面牆一台。本引擎是 Canvas 2D,中階機(i5 + 內顯)即可跑 4K@60;
  若日後改 WebGL 粒子海,配 RTX 4060 級獨顯(約 4–6 萬整機)
- 聲音:2.1 聲道主動式喇叭藏牆兩側即可;多展區用各自音量避免打架
- **Kiosk 自動化**(無人值守的關鍵):
  - 開機自動全螢幕:`chrome --kiosk --autoplay-policy=no-user-gesture-required "http://localhost:8000?ws=ws://localhost:9000"`
  - 橋接程式與本機伺服器用 systemd / pm2 / 工作排程器開機自啟 + 當機自動重啟
  - 每日閉館後自動重開機一次,展期穩定度大增

## 六、預算層級(總價概算,台幣)

| 層級 | 內容 | 概算 |
|------|------|------|
| 🌱 小樣(先做這個!) | 家用投影機/大電視 + webcam + 筆電,3m 牆 | **0–3 萬**(多半是既有設備) |
| 🌿 單牆正式版 | 6000lm 雷射投影 + LiDAR + 深度攝影機 + 主機 + 喇叭 | 15–35 萬(投影改租賃可壓到 8–15 萬) |
| 🌲 三幕完整版 | 主牆雙機融接 + 霧之廊 + 山靈之森 + 統一控制 | 50–120 萬 |

## 七、時程建議(以開展日回推)

| 週次 | 工作 |
|------|------|
| T-10~8 | 場勘、確定牆面尺寸與預算層級、租購清單下單 |
| T-8~6 | 內容調整(本引擎改成現場長寬比、加展覽文案)、橋接程式開發 |
| T-6~4 | **1:4 小樣**在工作室跑通全鏈路(感測→引擎→投影),邀 5–10 人試玩 |
| T-4~2 | 進場:吊裝投影、拉電、感測器定位、homography 校正 |
| T-2~0 | 現場整測:不同身高/人數/衣著測試、亮度與音量調整、kiosk 自動化驗證 |
| 展期 | 每日開閉館檢查表;遠端監控(TeamViewer/Tailscale);備援:備用 webcam 與 HDMI 線 |

## 八、過來人的坑

1. **環境光是投影的天敵** — 場勘時帶照度計,>150 lux 就要加遮光或改 LED 牆
2. **紅外感測器互打** — 深度攝影機與某些 LiDAR 同用紅外,定位時錯開視角
3. **觀眾會做你想不到的事** — 小孩拍打牆面、多人同時畫;引擎已支援多 stroke,
   但小樣測試時專門找小孩來玩
4. **「沒人互動」也是場景** — 裝置閒置時的畫面(日出循環)要美到能單獨成立,
   它其實是展期中出現最久的畫面
5. **先租後買** — 投影機與 LED 牆展期租賃很成熟,首展不要買設備
