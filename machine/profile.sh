# Sourced by login shells inside a Shellfiend machine. The control plane writes the two files below:
# machine.env is the same for every user; the per-user file holds that workcell's proxy identity.
[ -r /etc/shellfiend/machine.env ] && { set -a; . /etc/shellfiend/machine.env; set +a; }
[ -r "$HOME/.shellfiend/cell.env" ] && { set -a; . "$HOME/.shellfiend/cell.env"; set +a; }
