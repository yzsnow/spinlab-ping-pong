# SpinLab 乒乓球 · 3D 体感真实物理竞技 (Web / PWA / Android / iOS)

一款具备 **480Hz 国际乒联级空气动力学物理引擎**、可直接上架的跨平台 3D 乒乓球游戏，同时面向 **电脑端（摄像头 AI 隔空体感 + 鼠标）** 与 **手机端（单手竖屏/横屏触屏搓旋 + 陀螺仪握持挥拍 + 前置摄像头体感）** 打造。

## 核心特性

- **480Hz 真实物理引擎 (`src/physics/`)**
  - 四阶龙格-库塔（RK4）空气动力学积分：完整模拟重力、二次空气阻力、**马格努斯效应（Magnus Effect：上旋急坠前冲、下旋飘浮刹车、侧旋横向拐弯）** 与空气旋转衰减。
  - **Swept-CCD 连续碰撞检测**：彻底杜绝 30m/s 高速扣杀穿透薄球拍或球网，真实支持反胶摩擦起旋、擦边球（Edge Ball）与擦网滚网（Net Cord）。
- **四大全平台操控模式（随时一键切换）**
  1. **👆 手机触屏划屏 (`touch`)**：移动端自动默认启用。内置 **52px 指尖防遮挡悬浮偏移**，上划拉前冲上旋、下切削强下旋、斜拉拐侧旋，配合原生/网页触感震动反馈。
  2. **📱 手机陀螺仪挥拍 (`gyro`)**：把手机握在手中当真球拍挥动击球（支持 iOS 传感器权限请求与一键居中校准）。
  3. **📷 摄像头 AI 徒手体感 (`camera`)**：内置离线本地化 MediaPipe 手部模型（`public/mediapipe/`），搭载 1€ 自适应防抖滤波、120ms 模糊丢帧惯性滑行与 3D 收缩瞄准圈，100% 本地运算零上传。
  4. **🖱️ 电脑鼠标精准控拍 (`mouse`)**：3D 相机射线反投影精准锁定，左键上旋弧圈、右键/Shift 下旋削球、滚轮调仰角。
- **四大玩法与完整成长系统**
  - **🏆 世界巡回锦标赛**：挑战小林、佐藤（削球怪杰）、卢卡斯（侧旋魔术师）、雷诺（快攻暴君）、龙（大满贯魔王）5 站大师！
  - **⚡ 11 分快战**：4 档 AI、两球轮发、Deuce 决胜、LET 重发与 **🔥 烈焰爆冲（FEVER SMASH）** 必杀能量机制！
  - **🎯 60 秒街机靶心挑战**：轰碎移动靶、金色红心与旋转暴击门，冲击 `x5 FEVER` 连击！
  - **🤖 旋转实验室发球机**：自由设定旋转类型、转速、球速与落点分布，配套实时仪表与桌面落点雷达。
  - **🏓 球拍与赛场工坊 + 🎖️ 12 项生涯成就**：比赛赢取金币解锁 6 款特效球拍与 4 座主题球馆（奥运深蓝 / 经典翠绿 / 赛博霓虹 / 黑金总决赛）。

## 快速运行（电脑 & 手机局域网直连）

```bash
# 安装依赖
pnpm install

# 启动开发服务器（电脑与同一 Wi-Fi 下的手机均可访问）
pnpm dev

# 如需在手机局域网浏览器中开启「前置摄像头体感」或「陀螺仪挥拍」（移动浏览器要求 HTTPS）
pnpm dev:https

# 运行全套 Vitest 自动化测试
pnpm test

# 生产构建（自动分包 + PWA 离线资源）
pnpm build
```

## 手机端安装与原生 App 打包指南

### 方式一：一键安装全屏离线 PWA App（无需安装 Android Studio / Xcode，5 秒装上手机）
1. 手机与电脑连接同一 Wi-Fi，运行 `pnpm dev:https`（或部署 `dist/` 至任意 HTTPS 静态托管如 Vercel / Cloudflare Pages）。
2. 手机浏览器访问终端输出的 `https://<电脑局域网IP>:5174`：
   - **Android (Chrome / Edge)**：点击菜单 **「安装应用 / 添加到主屏幕」**。
   - **iPhone / iPad (Safari)**：点击底部 **「分享 → 添加到主屏幕」**。
3. 从手机桌面点击 **SpinLab乒乓** 图标启动，即可享受**全屏无地址栏、竖屏/横屏自适应 3D 视野、触感震动与 100% 离线畅玩**！

### 方式二：编译原生 Android APK / AAB（Google Play / 国内安卓商店上架）
仓库已内置完整配置好的 Capacitor 原生 Android 工程（`android/`，包名 `com.spinlab.pingpong`，已配置屏幕常亮、沉浸全屏、摄像头/震动权限与全分辨率自适应图标）：
- **本机一键打包**（需安装 JDK 21 与 Android SDK / Android Studio）：
  ```powershell
  pwsh -File scripts/build-android.ps1 -Variant debug
  # 或生成上架签名包：
  pwsh -File scripts/build-android.ps1 -Variant release
  ```
- **Android Studio 打开调试**：运行 `pnpm cap:sync` 后使用 Android Studio 打开 `android/` 目录直接连接手机运行。
- **GitHub Actions 云端免环境自动编译 APK**：推送代码到 GitHub，`.github/workflows/build-android.yml` 会自动编译并在 Actions Artifacts 中输出可直接安装到手机的 `app-debug.apk` 与 `app-release.aab`。

### 方式三：编译原生 iOS App（App Store 上架）
在 macOS 上执行 `pnpm build && npx cap sync ios && npx cap open ios`，在 Xcode 中配置签名团队即可真机运行与归档上架（`ios/App/App/Info.plist` 已配置好中英文摄像头与动作传感器权限说明及 1024×1024 无透明通道图标）。

## 上架合规材料
- 隐私政策页面：`public/privacy-policy.html`（游戏大厅与指南弹窗内置直达链接）
- 应用商店文案与权限审核说明：`store/STORE_LISTING.md`
