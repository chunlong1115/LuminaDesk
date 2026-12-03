import { describe, expect, it } from "vitest";
import { bucketOf, fileExtension, FOLDER_BUCKET, tidyPlan, type TidyItem } from "./tidy";

const file = (name: string, isDir = false): TidyItem => ({
  name,
  path: `C:\\Users\\me\\Desktop\\${name}`,
  is_dir: isDir,
});

describe("fileExtension", () => {
  it("返回小写扩展名", () => {
    expect(fileExtension("Photo.PNG")).toBe("png");
    expect(fileExtension("报告.pdf")).toBe("pdf");
  });

  it("无扩展名/隐藏文件/尾部点返回空串", () => {
    expect(fileExtension("README")).toBe("");
    expect(fileExtension(".gitignore")).toBe("");
    expect(fileExtension("weird.")).toBe("");
  });
});

describe("bucketOf", () => {
  it("文件夹归入文件夹分类", () => {
    expect(bucketOf(file("项目", true))).toBe(FOLDER_BUCKET);
  });

  it("常见类型命中对应分类", () => {
    expect(bucketOf(file("a.jpg"))).toBe("图片");
    expect(bucketOf(file("方案.docx"))).toBe("文档");
    expect(bucketOf(file("demo.mp4"))).toBe("音视频");
    expect(bucketOf(file("backup.7z"))).toBe("压缩包");
    expect(bucketOf(file("setup.exe"))).toBe("安装包");
  });

  it("快捷方式与未知扩展名保持原位", () => {
    expect(bucketOf(file("微信.lnk"))).toBeNull();
    expect(bucketOf(file("data.bin"))).toBeNull();
    expect(bucketOf(file("noext"))).toBeNull();
  });
});

describe("tidyPlan", () => {
  it("空列表生成空计划", () => {
    expect(tidyPlan([])).toEqual([]);
  });

  it("按固定顺序输出非空分类，未知项不计入", () => {
    const plan = tidyPlan([
      file("a.png"),
      file("b.zip"),
      file("c.jpg"),
      file("工具", true),
      file("微信.lnk"),
    ]);
    expect(plan.map((b) => b.name)).toEqual([FOLDER_BUCKET, "图片", "压缩包"]);
    expect(plan[0]?.paths).toEqual(["C:\\Users\\me\\Desktop\\工具"]);
    expect(plan[1]?.paths).toHaveLength(2);
    expect(plan[2]?.paths).toEqual(["C:\\Users\\me\\Desktop\\b.zip"]);
  });

  it("重复调用结果稳定（同一输入顺序一致）", () => {
    const items = [file("x.pdf"), file("y.mp3")];
    expect(tidyPlan(items)).toEqual(tidyPlan(items));
  });
});
