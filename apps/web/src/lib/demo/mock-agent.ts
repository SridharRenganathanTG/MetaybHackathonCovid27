import type { BrowserAction, DemoAgent, DemoEvent, Department } from "./types";

/**
 * A scripted stand-in for the real agent, for building and testing the UI.
 * It reacts to keywords in what the prospect says and drives a fake StockPilot screen.
 */

type Rule = {
  match: RegExp;
  reply: string;
  page?: string;
  topic?: string;
  handoff?: { department: Department; reason: string };
};

const rules: Rule[] = [
  {
    match: /(pric|discount|contract|enterprise|sap|integrat|residency|security review|talk to|expert|a person|human|someone)/i,
    reply: "That's a great question for our team. Let me bring in a colleague who can answer it properly.",
    handoff: { department: "sales", reason: "Custom commercial terms need approval from sales" },
  },
  {
    match: /(inventory|product|stock|reorder|item)/i,
    page: "products",
    topic: "Products and stock",
    reply:
      "Here's the Products page. You can search and filter every item, and set a reorder level so low-stock alerts fire before you run out.",
  },
  {
    match: /(order|purchase|supplier)/i,
    page: "orders",
    topic: "Purchase orders",
    reply: "This is Orders. Every low-stock item can become a purchase order in one click, and you can track it until it's received.",
  },
  {
    match: /(report|sales|analytic|chart|store)/i,
    page: "reports",
    topic: "Reports",
    reply: "Reports shows sales by store. Each bar is a store, so you can spot your best and weakest locations quickly.",
  },
  {
    match: /(plan|billing|subscription)/i,
    page: "billing",
    topic: "Plans",
    reply: "These are the plans. Starter and Growth are self-serve. Enterprise is tailored for larger chains.",
  },
  {
    match: /(dashboard|overview|home|start)/i,
    page: "dashboard",
    topic: "Dashboard",
    reply: "This is the dashboard: total stock value, low-stock alerts and today's orders, all in one place.",
  },
];

const pageTitle: Record<string, string> = {
  dashboard: "Dashboard",
  products: "Products",
  orders: "Orders",
  reports: "Reports",
  billing: "Billing",
};

export class MockDemoAgent implements DemoAgent {
  private emit: (e: DemoEvent) => void = () => {};
  private timers: ReturnType<typeof setTimeout>[] = [];
  private humanJoined = false;
  private handoffPending = false;
  private seen: string[] = ["the dashboard"];

  connect(onEvent: (e: DemoEvent) => void) {
    this.emit = onEvent;
    this.at(500, { type: "agent.thinking" });
    this.at(900, { type: "agent.action", action: { type: "navigate", target: "login" }, label: "Logging in to StockPilot" });
    this.at(2200, { type: "agent.action", action: { type: "navigate", target: "dashboard" }, label: "Opening Dashboard" });
    this.at(2600, { type: "topic.shown", topic: "Dashboard" });
    this.at(2800, {
      type: "agent.message",
      text: "Hi, I'm MetaMate. I've logged in to StockPilot for you. This is the dashboard. What would you like to see first: products, orders or reports?",
    });
    return () => this.clear();
  }

  ask(text: string) {
    const rule = rules.find((r) => r.match.test(text));
    this.at(300, { type: "agent.thinking" });

    if (!rule) {
      this.at(1100, {
        type: "agent.message",
        text: "Good question. I can show you products and stock, purchase orders, reports or plans. Which one would help most?",
      });
      return;
    }

    if (rule.handoff) {
      if (this.humanJoined) {
        this.at(900, { type: "agent.message", text: "Priya is here and can take that one." });
        return;
      }
      if (this.handoffPending) {
        this.at(900, { type: "agent.message", text: "My colleague is joining now and has your question." });
        return;
      }
      this.handoffPending = true;
      const askedForPerson = /(talk to|expert|a person|human|someone)/i.test(text);
      this.at(1000, {
        type: "agent.message",
        text: askedForPerson ? "Of course. I'm bringing in an expert from our team right now." : rule.reply,
      });
      this.at(1600, { type: "handoff.requested", ...rule.handoff, question: text });
      this.at(7000, { type: "human.joined", name: "Priya", role: "Sales" });
      this.at(7400, {
        type: "agent.message",
        text: `Priya, welcome. They're asking: "${text}" So far they've seen ${this.seenSummary()}.`,
      });
      this.at(12500, {
        type: "human.message",
        name: "Priya",
        text: "Thanks MetaMate. For a chain that size we'd look at Enterprise. Let me take you through how that works.",
      });
      this.at(12600, () => {
        this.humanJoined = true;
        this.handoffPending = false;
      });
      return;
    }

    const seenName = `${pageTitle[rule.page!].toLowerCase()}`;
    if (!this.seen.includes(seenName) && !this.seen.includes(`the ${seenName}`)) this.seen.push(seenName);

    const action: BrowserAction = { type: "navigate", target: rule.page! };
    this.at(900, { type: "agent.action", action, label: `Opening ${pageTitle[rule.page!]}` });
    this.at(1900, { type: "topic.shown", topic: rule.topic! });
    this.at(2000, { type: "agent.message", text: rule.reply });
  }

  end() {
    this.clear();
    this.emit({ type: "session.ended" });
  }

  private seenSummary() {
    const s = this.seen;
    return s.length === 1 ? s[0] : `${s.slice(0, -1).join(", ")} and ${s.at(-1)}`;
  }

  private at(ms: number, what: DemoEvent | (() => void)) {
    this.timers.push(
      setTimeout(() => (typeof what === "function" ? what() : this.emit(what)), ms),
    );
  }

  private clear() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }
}

/** The one place that decides which agent the call page uses. */
export function createDemoAgent(_sessionId: string): DemoAgent {
  return new MockDemoAgent();
}
