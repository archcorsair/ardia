import subprocess, sys
B="crates/ardia-app/src/"
P=B+"media/pip.rs"
M=B+"media.rs"
W=B+"live/waiting.rs"
breaks=[
 ("1 the exit drops the protection at once",P,"            self.pip_asked_to_close.insert(tab.clone());\n","            log::trace!(\"asked\");\n","a_picture_in_picture_video_that_ignores_the_exit"),
 ("2 the WebKit close drops it at once",B+"webkit/media.rs","media.ask_pip_to_close(tab)","media.book.set_pip(tab, false)","a_picture_in_picture_video_counts_as_in_use_until"),
 ("2b the button waits for the report",P,"        let shown = self.book.set_pip(tab, false);\n","        let shown = self.book.pip_open.contains(tab);\n","the_next_click_after_an_ignored_exit"),
 ("2c a new page keeps the protection",M,"            (had, media.pip_asked_to_close.remove(tab))\n","            (had, false)\n","a_tab_whose_exit_report_never_comes"),
 ("2d a page that is gone keeps it",M,"media.pip_asked_to_close.remove(tab) || media.book","media.book","a_tab_whose_exit_report_never_comes"),
 ("3 marks outlive the account",W,"            self.another_accounts.store(true, Ordering::Release);\n","            log::trace!(\"kept\");\n","a_tab_marked_for_one_github_account_stays"),
 ("4 a close doesn't wait for the marks to go",B+"live/mod.rs","                            && !self.github_marks.are_another_accounts()))\n","                            && !r.item_id.is_empty()))\n","a_close_that_runs_before_the_old_accounts_marks"),
 ("5 every sign-in forgets the marks",W,"            && login.replace(to.login.clone()).as_ref() != Some(&to.login)\n","            && login.replace(to.login.clone()).as_ref() != Some(&String::new())\n","a_tab_marked_before_you_sign_in_to_github_again"),
 ("6 the retry runs before engine events",W,"            self.on_main(Box::new(LiveHub::close_all_completed_tabs));\n        }\n    }\n","            self.close_all_completed_tabs();\n        }\n    }\n","a_capture_reported_right_after_you_leave"),
]
PAIRS=[("1 ","3 "),("2 ","4 "),("2b ","5 "),("2c ","6 "),("2d ",)]
def swap(p,a,b):
    t=open(p).read(); assert t.count(a)==1,(p,a,t.count(a)); return t,t.replace(a,b)
rounds=[[x for x in breaks if x[0].startswith(pair)] for pair in PAIRS]
assert sorted(x[0] for r in rounds for x in r)==sorted(x[0] for x in breaks)
assert all(len({x[1] for x in r})==len(r) and len({x[4] for x in r})==len(r) for r in rounds)
if "--check" in sys.argv:
    for name,p,a,b,_ in breaks: swap(p,a,b)
    print("all",len(breaks),"breaks match, in",len(rounds),"builds"); sys.exit()
missed=0
for r in rounds:
    old={}
    for name,p,a,b,_ in r: old[p],new=swap(p,a,b); open(p,"w").write(new)
    run=subprocess.run(["cargo","test","-p","ardia-app","--lib","--",*[x[4] for x in r]],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
    for p,text in old.items(): open(p,"w").write(text)
    lines=run.stdout.splitlines()
    print("\n".join(l[:220] for l in lines if l.startswith("error") or "panicked" in l or "test result" in l))
    for name,_,_,_,test in r:
        caught=any(l.startswith("test ") and test in l and l.endswith("FAILED") for l in lines); missed+=not caught
        print("BREAK",name,"|","caught by "+test if caught else "MISSED",flush=True)
print("missed breaks",missed); sys.exit(missed)
