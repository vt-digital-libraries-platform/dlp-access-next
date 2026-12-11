import { CommandError } from "../lib/command-runner";
import { fakeRunner } from "./fake-runner";

describe("fakeRunner", () => {
  test("records every command it is given, in order, including ones that fail", () => {
    const run = fakeRunner(({ executable, args }) => {
      if (executable === "aws") {
        throw new CommandError("aws", 254, "ResourceNotFoundException");
      }
      return `${executable} ${args.join(" ")}`;
    });

    expect(run("git", ["rev-parse", "HEAD"])).toBe("git rev-parse HEAD");
    expect(() =>
      run("aws", ["elasticbeanstalk", "describe-environments"]),
    ).toThrow(CommandError);
    run("git", ["status", "--porcelain"]);

    expect(run.commands).toEqual([
      { executable: "git", args: ["rev-parse", "HEAD"] },
      {
        executable: "aws",
        args: ["elasticbeanstalk", "describe-environments"],
      },
      { executable: "git", args: ["status", "--porcelain"] },
    ]);
  });
});
