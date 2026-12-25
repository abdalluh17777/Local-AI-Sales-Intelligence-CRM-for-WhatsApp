import { BookOpen, ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Ltr } from "@/components/Ltr";
import { tt } from "@/features/templates/i18n";
import { cn } from "@/lib/utils";

function Code({ children }: { children: ReactNode }) {
  return (
    <Ltr className="rounded-xs bg-surface-2 px-1 font-mono text-meta text-foreground">{children}</Ltr>
  );
}

/** Collapsible card with the rendering rules: spin first, then Jinja in a sandbox (app.campaigns.render). */
export function SyntaxHelp({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <section className={cn("rounded-xl border bg-card", className)} data-testid="syntax-help">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center gap-2 rounded-xl px-4 py-3 text-start text-sm font-semibold outline-none hover:bg-surface-2/60 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <BookOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="flex-1">{tt.help.title}</span>
          <span className="sr-only">{open ? tt.help.hide : tt.help.show}</span>
          <ChevronDown className={cn("size-4 shrink-0 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </h2>
      {open ? (
        <div id={bodyId} className="border-t px-4 py-3 text-sm leading-7">
          <ol className="flex list-decimal flex-col gap-2 ps-5">
            <li>
              تُحسم <strong>البدائل</strong> أولاً، في مرور واحد من بداية النص إلى نهايته: المجموعة <Code>{"{أ|ب|ج}"}</Code>{" "}
              تُستبدل بخيار واحد منها.
            </li>
            <li>
              ما بين <Code>{"{{ … }}"}</Code> و<Code>{"{% … %}"}</Code> صيغة Jinja، وتُنسخ كما هي حرفاً بحرف أثناء حسم البدائل،
              فلا تُعامل أقواسها كبدائل.
            </li>
            <li>
              يجوز أن يحتوي الخيار الواحد على متغيرات Jinja، مثل <Code>{"{أهلاً {{contact.first_name}}|مرحباً}"}</Code>.
            </li>
            <li>لا تتداخل المجموعات: لا يجوز وضع مجموعة بدائل داخل مجموعة أخرى.</li>
            <li>
              القوسان دون خط عمودي مثل <Code>{"{abc}"}</Code>، والقوس <Code>{"{"}</Code> الذي لا يُغلق، يبقيان في النص كما هما.
            </li>
            <li>
              لكتابة القوس أو الخط العمودي حرفياً اسبقه بشرطة مائلة: <Code>{"\\{"}</Code> <Code>{"\\}"}</Code>{" "}
              <Code>{"\\|"}</Code>.
            </li>
            <li>
              يُثبَّت الاختيار لكل مستلم ببذرة خاصة به، فإعادة توليد الرسالة للمستلم نفسه تعطي النص نفسه تماماً.
            </li>
            <li>
              بعد ذلك تُنفَّذ Jinja في بيئة معزولة: المتغير الناقص أو الفارغ يُبلَّغ عنه ويمنع إرسال الرسالة، أما داخل{" "}
              <Code>{"{% if %}"}</Code> فيُعدّ ببساطة شرطاً غير متحقق، مثل{" "}
              <Code>{"{% if contact.first_name %}أستاذ {{contact.first_name}}{% endif %}"}</Code>.
            </li>
          </ol>
        </div>
      ) : null}
    </section>
  );
}
