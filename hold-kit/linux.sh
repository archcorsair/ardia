set -uo pipefail
w=$HOME/pe; mkdir -p "$w" target/hold
get() { mkdir -p "$w/$1"; curl -fsSL -o "$w/$1.tar.xz" "https://github.com/ardia-browser/ardia/releases/download/v$2/Ardia-$2-linux-x64.tar.xz" && echo "$3  $w/$1.tar.xz" | sha256sum -c && tar -xJf "$w/$1.tar.xz" -C "$w/$1" --strip-components=1; }
sudo apt-get install -y -q xvfb x11-utils xauth at-spi2-core dbus-bin mesa-vulkan-drivers > /dev/null 2>&1 & a=$!
get 52 0.2.52 e0cd7236df2c0fb97c758a1a8fb88cbef0be6418cd801cb9b13492346a9b4414 & b=$!
get 7 0.2.53-nightly.7 a7b8cd01dff340e34a0f59bfb66f17d758f73987ce1384246cdaa3fd87ec77e5
wait $a $b
mkdir -p "$HOME/hk"; cc -O2 -Wall -o "$HOME/hk/slow" hold-kit/slow.c
echo "127.0.0.1 ib.adnxs.com static.criteo.net cdn.taboola.com plain.example.com" | sudo tee -a /etc/hosts
cp -a "$w/7" "$w/bare"; find "$w/bare" -type d -name ublock -prune -exec rm -r {} +
sed "s#@#$w#g" hold-kit/linux.json > /tmp/plan.json
node hold-kit/measure.mjs /tmp/plan.json target/hold
