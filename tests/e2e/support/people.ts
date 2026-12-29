/**
 * The demo accounts the browser tests sign in with (artifacts/api-server/src/demo/people.ts).
 * All of them use the password of the run: password() in run-info.ts.
 * "developer" is left out on purpose: its modules make that account a task manager, not an ordinary employee.
 */
export const PEOPLE = {
  /** Super Admin. */
  root: { email: "admin@agencyos.test", name: "Admin", home: "/dashboard" },
  manager: { email: "rohan.pebblewick@agencyos.test", name: "Rohan Pebblewick", home: "/dashboard" },
  finance: { email: "omkar.ledgerwood@agencyos.test", name: "Omkar Ledgerwood", home: "/dashboard" },
  hr: { email: "farah.bluebell@agencyos.test", name: "Farah Bluebell", home: "/employee/dashboard" },
  contentLead: { email: "pooja.moonstone@agencyos.test", name: "Pooja Moonstone", home: "/employee/dashboard" },
  /** Content coordinator: prepares posts through the API. */
  pc: { email: "riya.pinwheel@agencyos.test", name: "Riya Pinwheel", home: "/employee/dashboard" },
  /** Ordinary employees, without any manager right. */
  editor: { email: "sameer.jumpcut@agencyos.test", name: "Sameer Jumpcut", home: "/employee/dashboard" },
  videographer: { email: "tenzin.lightleak@agencyos.test", name: "Tenzin Lightleak", home: "/employee/dashboard" },
  designer: { email: "kiran.paintbox@agencyos.test", name: "Kiran Paintbox", home: "/employee/dashboard" },
} as const satisfies Record<string, { email: string; name: string; home: "/dashboard" | "/employee/dashboard" }>;

export type PersonKey = keyof typeof PEOPLE;
