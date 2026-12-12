export type DaemonIssueKind =
  | "not-running"
  | "not-responding"
  | "permission"
  | "lost"
  | "unknown";

export interface DaemonFixStep {
  text: string;
  command?: string;
}

export interface DaemonDiagnosis {
  kind: DaemonIssueKind;
  title: string;
  explanation: string;
  steps: DaemonFixStep[];
}

const OS_ERROR_KIND: Record<number, DaemonIssueKind> = {
  2: "not-running",
  13: "permission",
  32: "lost",
  104: "lost",
  111: "not-responding",
};

const SERVICE = "griffon-daemon";

export function daemonIssueKind(error: string): DaemonIssueKind {
  if (error.startsWith("Reader thread stopped")) return "lost";
  const match = /os error (\d+)/.exec(error);
  if (!match) return "unknown";
  return OS_ERROR_KIND[Number(match[1])] ?? "unknown";
}

function restartSteps(isDevelopment: boolean): DaemonFixStep[] {
  if (isDevelopment) {
    return [
      {
        text: "Build the daemon, then start it from the repository root:",
        command: "cargo build -p griffon-daemon && just run-daemon",
      },
      { text: "Check the daemon's terminal output for errors if it stops again." },
    ];
  }
  return [
    { text: "Restart the service:", command: `sudo systemctl restart ${SERVICE}` },
    { text: "If it stops again, check its logs:", command: `journalctl -u ${SERVICE} -e` },
  ];
}

export function diagnoseDaemonError(error: string, isDevelopment: boolean): DaemonDiagnosis {
  const kind = daemonIssueKind(error);

  switch (kind) {
    case "not-running":
      return {
        kind,
        title: "The background service isn't running",
        explanation:
          "Griffon can't find its background service (griffon-daemon). Scans, schedules and extensions won't work until the service is running.",
        steps: isDevelopment
          ? restartSteps(true)
          : [
              { text: "Start the service:", command: `sudo systemctl start ${SERVICE}` },
              {
                text: "Make it start automatically when the computer boots:",
                command: `sudo systemctl enable ${SERVICE}`,
              },
              { text: "If it stops again, check its logs:", command: `journalctl -u ${SERVICE} -e` },
            ],
      };
    case "not-responding":
      return {
        kind,
        title: "The background service isn't responding",
        explanation:
          "The background service's connection point exists, but nothing is answering. The service probably stopped unexpectedly.",
        steps: restartSteps(isDevelopment),
      };
    case "permission":
      return {
        kind,
        title: "Griffon isn't allowed to reach the background service",
        explanation:
          "Your user account doesn't have permission to talk to the background service. Access is limited to members of the griffon group.",
        steps: [
          { text: "Add your user to the griffon group:", command: "sudo usermod -aG griffon $USER" },
          {
            text: "Restart your computer so the change applies. Logging out and back in is often not enough.",
          },
        ],
      };
    case "lost":
      return {
        kind,
        title: "Connection to the background service was lost",
        explanation:
          "The background service stopped or restarted while Griffon was connected. Anything that was running may not have finished.",
        steps: isDevelopment
          ? restartSteps(true)
          : [
              { text: "Check whether the service is running:", command: `systemctl status ${SERVICE}` },
              ...restartSteps(false),
            ],
      };
    default:
      return {
        kind,
        title: "Can't connect to the background service",
        explanation:
          "Griffon couldn't reach its background service (griffon-daemon). Scans, schedules and extensions won't work until it's connected.",
        steps: isDevelopment
          ? restartSteps(true)
          : [
              { text: "Check whether the service is running:", command: `systemctl status ${SERVICE}` },
              ...restartSteps(false),
            ],
      };
  }
}
