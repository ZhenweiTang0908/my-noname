# 如何运行无名杀

## 一、安装环境（前置条件）

### Node.js (^20.19.0 || >=22.12.0)

打开 [Node.js 官方下载页面](https://nodejs.org/)，找到最新的版本。

- Windows：下载 `.msi` 安装包，点击“下一步”直到安装完成。
- macOS：下载 `.pkg` 安装包，双击安装。

验证（输出版本号）：

   ```bash
   node -v
   npm -v
   ```

### pnpm (>=9)

在命令行输入：

```bash
npm install -g pnpm
```

验证（输出版本号）：

```bash
pnpm -v
```

## 二、安装依赖

在项目根目录执行：

```bash
pnpm install
```

## 三、启动项目

- ### 开发环境

  执行：
  
  ```bash
  pnpm dev
  ```
  
  使用vite服务器开发。浏览器会自动打开，占用本地的8080端口和8089端口。

- ### 构建项目

  - 打包代码（只包含运行时必要的代码）：
  
    ```bash
    pnpm build
    ```
  
  - 打包离线包（包含完整源代码以及这个版本更新的素材）：
  
    ```bash
    pnpm generateTestPack
    ```
  
  - 打包完整包（包含完整源代码、所有素材和所有内置扩展）：
  
    ```bash
    pnpm build
    ```

- ### 语法检查

  执行：
  
  ```bash
  pnpm lint
  ```
  
  进行eslint检查，如果没有任何输出即可提交，否则请检查提示位置。

## Q&A

1. **Q:** 执行npm命令的时候提示:

    ```powershell
    无法加载文件 path/to/your/nodejs/npm.ps1, 因为在此系统上禁止运行脚本。
    ```

    **A:** 使用管理员权限打开VSCode。如果仍未解决，请先在命令行输入以下命令：

    ```powershell
    set-executionpolicy remotesigned -scope currentuser
    ```
2. **Q:** 如何在本地打包electron程序（windows系统）？

    **A:** 请先确保以下命令能够正常执行：
    ```bash
    pnpm dev
    pnpm build      #输出在./dist文件夹
    ```
    然后在项目根目录执行打包命令：
    ```bash
    pnpm -F @noname/electron build:win
    ```
    这条命令构建结果会输出到`./output/`文件夹，其中`./output/win-uppackd/noname.exe`目录中的文件可以直接运行。

    注意：若构建时有网络问题，请设置mirror或添加代理，相关操作请自行百度。
3. **Q:** 如何在本地打包electron程序（macos系统）？

    **A:** 请先确保以下命令能够正常执行：
    ```bash
    pnpm dev
    pnpm build      #输出在./dist文件夹
    ```
    然后在项目根目录执行打包命令：
    ```bash
    pnpm -F @noname/electron build:mac
    ```
    这条命令构建结果会输出到`./output/`文件夹。
    由于旧的macbook使用intel芯片，新的macbook使用arm芯片，所以可以先修改一下配置文件：`./apps/electron/build.ts`，例如，针对intel芯片的macbook，可以修改为：
    ```js
    main(Platform.MAC.createTarget("dmg", Arch.x64), {
			mac: {
				identity: null,
			},
		});
    ```
    若构建dmg有报错，可以先直接构建为zip版：
     ```js
    main(Platform.MAC.createTarget("zip", Arch.x64), {
			mac: {
				identity: null,
			},
		});
    ```
    注意：若构建时有网络问题，请设置mirror或添加代理，相关操作请自行百度。
4. **Q:** 如何在本地开启联机服务器（windows系统）？

    **A:** 在项目根目录执行命令，启动ws服务：
    ```bash
    pnpm -F @noname/server dev
    ```
    这条命令启动ws服务，监听本地的8082端口。
    在联机模式中，地址填写为：`localhost:8082`即可进入联机大厅。

    **在网页端联机**：`pnpm dev` 启动的网页端会按同源推导联机地址（默认 `ws://<当前地址>/ws`），
    dev 服务器已把 `/ws` 转发到 8082，因此地址输入框的默认值可以直接使用；也可以手动填写
    `ws://localhost:8082/ws`。用另一台设备（或手机）测试时，把地址换成电脑的局域网 IP，例如
    `ws://192.168.1.10:8082/ws`，并保证服务以 `HOST=0.0.0.0` 启动。

    **在同一台电脑上开两个客户端测试**：请使用两个互相隔离的浏览器存储，例如一个正常窗口 +
    一个无痕窗口、两个不同浏览器，或用手机配合电脑。联机身份标识（`noname_0.9_key`）与房间
    恢复凭证都保存在该站点的 localStorage 中，同一浏览器配置文件下的两个标签页会共用身份，
    可能导致房间号相同或互相顶号。

    大厅房间列表会在未进入房间时定期刷新，因此后建的房间也会出现；已经在房间里时不会刷新。
