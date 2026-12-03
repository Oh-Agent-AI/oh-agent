// City SDK 的通用 Creator 校验入口。供 Studio 与其他调用方使用；不包含
// QuickJS 的 globalThis 注册副作用——嵌入式桥接单独走 ./embedded-gate。
export * from "./sdkValidation";
export * from "./cityWorldOperations";
