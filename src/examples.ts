export interface Example {
  id: string;
  label: string;
  before: string;
  after: string;
}

export const examples: Example[] = [
  {
    id: "rename",
    label: "Renamed field",
    before: `interface ProcessOrderJob {
  orderId: string;
  customerId: string;
  amount: number;
}
`,
    after: `interface ProcessOrderJob {
  orderId: string;
  amountInPaise: number;
}
`,
  },
  {
    id: "status",
    label: "New status",
    before: `interface ShipmentJob {
  orderId: string;
  status: "packed" | "shipped";
}
`,
    after: `interface ShipmentJob {
  orderId: string;
  status: "packed" | "shipped" | "returned";
}
`,
  },
  {
    id: "nested",
    label: "Inside a list",
    before: `interface Item {
  sku: string;
  price: number;
}

interface InvoiceJob {
  invoiceId: string;
  items: Item[];
}
`,
    after: `interface Item {
  sku: string;
  price: string;
  quantity: number;
}

interface InvoiceJob {
  invoiceId: string;
  items: Item[];
}
`,
  },
  {
    id: "optional",
    label: "Optional field",
    before: `interface SendEmailJob {
  to: string;
  subject: string;
}
`,
    after: `interface SendEmailJob {
  to: string;
  subject: string;
  replyTo?: string;
}
`,
  },
  {
    id: "review",
    label: "Needs review",
    before: `interface ReportJob {
  reportId: string;
  filters: any;
}
`,
    after: `interface ReportJob {
  reportId: string;
  filters: any;
  requestedAt?: Date;
}
`,
  },
];
