# Android 真实 LLM 验证:两个坑与做法(2026-11-28)

这份笔记是一次「web + Android 双平台真实 LLM 端到端」排障的直接产物。
两个坑都不是业务代码问题,但它们会让**验证本身失真** —— 你以为在测新代码,
其实在测旧的,或者根本没接上真模型。都踩过两轮才定位。

---

## 坑 1:`src/` 改了,APK 不重打包

**现象**

```
$ ./gradlew assembleRelease
BUILD SUCCESSFUL in 8s
461 actionable tasks: 19 executed, 442 up-to-date
```

8 秒"成功",但 `app/android/app/build/outputs/apk/release/app-release.apk` 的
mtime 不变,解包出来的 `assets/index.android.bundle` 还是上一次的 —— 真机跑的是旧代码。

**原因**

Expo/RN 插件生成的 `createBundle<Variant>JsAndAssets` 只把 `app/` 图内的文件当输入。
本项目一半代码在 `app/` 之外的 `../src`(经 tsconfig 路径引入),对 gradle 是
**不可见输入**,所以 Gradle 判定"没变"。

**做法**

`app/android/app/build.gradle` 末尾追加(注意 `app/android` 是 `expo prebuild`
的产物、在 .gitignore 里,重新 prebuild 会丢 —— 见文末):

```gradle
def repoRoot = file("${rootDir}/../../")
tasks.configureEach { t ->
    if (t.name.toLowerCase().startsWith("createbundle") && t.name.endsWith("JsAndAssets")) {
        t.inputs.dir("${repoRoot}/src").withPathSensitivity(PathSensitivity.RELATIVE).optional()
    }
}
```

**怎么确认生效**:改一行 `src/` 里的代码,`assembleRelease` 应从「8s / 442 up-to-date」
变成「~26s」并打印 `> Task :app:createBundleReleaseJsAndAssets`;再解包 APK 搜那行
新代码里的字面量,搜得到才算进了包。

一次性绕法:`./gradlew assembleRelease --rerun-tasks`(约 8 分钟全量重跑)。

---

## 坑 2:`EXPO_PUBLIC_LLM_*` 烘不进 Android 包

**现象**

logcat 里:

```
[soa info] 开始分析 0700.HK(市场:hk,模式:演示占位 LLM)
[soa info] 分析结束:耗时 10.8s
```

10 秒跑完 7 个角色、每份报告 86 字符 —— 是占位 LLM,不是真模型。

**原因**

应用侧读 `EXPO_PUBLIC_LLM_*`,由 babel-preset-expo 在**构建时内联**。
web 端走 `expo export`,那一步会加载 `app/.env`,键能进去;
Android release 走 Gradle 的 `export:embed`,**不加载 .env**。

**怎么确认**:解包 APK 的 `assets/index.android.bundle`,搜 `https://` 主机 ——
自定义 LLM 域名根本不在里面,只有库自带的默认域(`docs.langchain.com`、
`query2.finance.yahoo.com` 之类)。同时 bundle 里也搜不到 `EXPO_PUBLIC_LLM_API_KEY`
这个**名字**(说明确实被内联了,只是内联成了空串)。

试过且**无效**的三种做法(别再重复):
1. 先跑 `tools/sync-app-env.mjs` 再重打 APK(它只写 `app/.env`,Android 不读);
2. 把三个变量 `export` 进 gradle 进程环境;
3. `./gradlew --stop` 换新 daemon + `--rerun-tasks --no-build-cache`。

**做法:走用户真实路径 —— 设置面板输入**

`tools/android-settings-seed.mjs`:读根 `.env` → 驱动 UI(打开菜单 → 设置 →
三个输入框 → 保存 LLM 配置)。键落进 `soa-settings.json`,`loadSettings()` 从存储读,
与构建方式无关。值全程不打印。

```bash
npm run e2e:android:seed          # = node tools/android-settings-seed.mjs --clear-first
node tools/android-e2e-hk.mjs --apk <apk>   # 注意:不要加 --clear,否则键被抹掉
```

保存按钮会顺带做可达性探测,所以"可达性检测未见失败"本身就是一次真连通证明。
**之后别再带 `--clear` 跑 E2E** —— 那会抹掉刚灌进去的键,退回演示模式。

---

## 附:一次真跑的数据(对照用)

| | web(Chrome) | Android(模拟器) |
|---|---|---|
| 真实 LLM 总时长 | 1371s | 1205.5s |
| 角色完成 | 7/7 | 7/7 |
| 断言 | 17/17 | 23/23 |
| console/异常 | 0 | 0 FATAL |

等待上限:**web** `SOA_E2E_ANALYZE_MS`(默认有键 30 min),
**Android** `SOA_E2E_ANALYSIS_TIMEOUT_MS`(默认 30 min,实测建议 ≥50 min ——
遇到重试会更长)。两个脚本原来都按 600s/1800s 卡,会在健康的跑动中报"未完成"。

---

## 文末:坑 1 的补丁怎么长期留存

`app/android/` 是 `expo prebuild` 产物,已被 .gitignore。所以上面的 gradle 片段
**不会**进版本库,重新 prebuild 就没了。长期方案是把这段写成一个 **Expo config
plugin**(`app/app.config.js` 里注册,`withDangerousMod` 往 `build.gradle` 追加),
让它在每次 prebuild 时自动生效。这项工作尚未做 —— 在那之前,改过 `src/` 后请用
`--rerun-tasks` 打包,或用上面的"怎么确认生效"自检一次。
