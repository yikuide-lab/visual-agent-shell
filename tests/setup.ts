import { configure } from "@testing-library/dom";

/**
 * 全量并行跑 300+ 测试文件时，CPU 争用会把 findBy* 的 1s 默认等待压到临界值。
 * 放宽异步工具超时（不改变断言语义），避免与实际功能无关的 flaky 失败。
 */
configure({ asyncUtilTimeout: 5_000 });
