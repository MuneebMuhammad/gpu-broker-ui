"use client";

import { useRouter } from "next/navigation";
import { ChatWorkspace } from "@/components/broker/chat-workspace";

export default function NewRequest() {
  const { bfcacheId } = useRouter();
  return <ChatWorkspace key={bfcacheId} />;
}
