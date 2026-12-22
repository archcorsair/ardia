import unittest
from sampler import FONT, Follower


class SamplerTest(unittest.TestCase):
    def test_a_turn_ends_in_the_loop_and_each_block_names_its_font(self):
        said = []
        follower = Follower(said.append)
        ms = 1_000_000
        font = ('fc', '00', '12', '/usr/share/fonts/truetype/noto/Noto Sans.ttf')
        for at, state, call, which in [(0, 'S', '7', None), (1, 'R', 'running', None), (2, 'D', '-1', font), (7, 'R', '-1', None), (8, 'D', '-1', None), (13, 'R', '-1', None), (20, 'S', '232', None), (21, 'R', 'running', None), (23, 'S', '7', None)]:
            follower.step(at * ms, state, call, lambda which=which: which)
        self.assertEqual(said, [f'D {7 * ms} {5 * ms}', f'F {7 * ms} {5 * ms} {0xfc * 2 ** 20} 12 Noto Sans.ttf', f'D {13 * ms} {5 * ms}', f'T {20 * ms} {19 * ms}'])

    def test_only_mapped_fonts_are_found(self):
        maps = '7f00-7f01 r--p 00000000 08:01 55 /usr/lib/libc.so.6\n7f02-7f03 r--p 00000000 fc:03 77                         /usr/share/fonts/a b.ttf\n'
        self.assertEqual(FONT.findall(maps), [('fc', '03', '77', '/usr/share/fonts/a b.ttf')])


unittest.main()
