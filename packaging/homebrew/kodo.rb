class Kodo < Formula
  desc "Terminal coding agent with full-screen UI (opencode alternative)"
  homepage "https://github.com/bobby33400/kodo"
  url "__URL__"
  sha256 "__SHA256__"
  version "0.1.0"

  depends_on "node"

  def install
    # The release tarball already contains the compiled code and its
    # dependencies, so nothing is downloaded during installation.
    libexec.install Dir["*"]
    (bin/"kodo").write_env_script libexec/"bin/kodo.js", PATH: "#{Formula["node"].opt_bin}:$PATH"
  end

  test do
    assert_match "Terminal-Coding-Agent", shell_output("#{bin}/kodo --help")
  end
end
