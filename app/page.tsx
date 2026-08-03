import { redirect } from "next/navigation";

/** 진입점은 대시보드다. 거래 목록은 /trades 로 옮겼다. (design/13 §3.1) */
export default function Home() {
  redirect("/dashboard");
}
